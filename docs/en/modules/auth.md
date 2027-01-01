# Authentication and OAuth

> **Modules covered:** `auth`, `oauth`, `users`
> **Level:** intermediate  ·  **Reading time:** 18 min

## Contents

- [1. What it is and what it is for](#1-what-it-is-and-what-it-is-for)
- [2. A small, complete example](#2-a-small-complete-example)
- [3. How it works inside](#3-how-it-works-inside)
- [4. Why it was built this way](#4-why-it-was-built-this-way)
- [5. What it protects](#5-what-it-protects)
- [6. Study the tests](#6-study-the-tests)
- [7. For interviews](#7-for-interviews)
- [8. Try it yourself](#8-try-it-yourself)

## 1. What it is and what it is for

Authentication answers one question: **who is calling?** The `users` module stores the accounts, the `auth` module lets a person register, log in, refresh the session and log out, and the `oauth` module adds "Log in with Google, GitHub or LinkedIn".

After a login the client receives two **JWT** tokens (a signed text that says who you are): a short **access token** for every request and a longer **refresh token** to get a new access token. Every login also opens a **session** (a row in `user_sessions`), so you can see where an account is logged in and close one session at a time.

## 2. A small, complete example

Every request needs the header `x-api-key` (your app key). Requests of a logged-in user also send `Authorization: Bearer {{access_token}}`.

**Step 1. Register.** The account stays pending until the person opens the link that was emailed.

```bash
curl -X POST http://localhost:3000/auth/register \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "first_name": "Example", "last_name": "Owner", "email": "owner@example.com", "password": "Valid#Pass1" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "email": "ana@example.com" },
  "info": "Check your email to activate the account"
}
```

**The password policy** (`AUTH.PASSWORD_POLICY`, see [the policy](#the-password-policy)) and **the email rule** (`EMAIL_REGEX` in `tenshi/data/json/regex.json`) apply to register, create and edit user, reset password and the invitations (the email rule; the policy is for passwords):

- A password follows the policy below: by default 8 to 128 characters with a lowercase letter, an uppercase letter, a digit and a **symbol: anything that is not a letter, a digit or a space** (`- _ . + = ~ ? ¡ €`, not only `!@#`), in any alphabet (`Ñandú2026?` is valid), without the name or the email of the person. A refused password answers `400` with the rules it failed, and never repeats the value.
- An email has at most 254 characters, at most 64 before the `@`, no dot at the start or end of the name and no `..`, and a domain of labels of 1 to 63 characters with a TLD of 2 letters or more (`xn--` works). It is trimmed and its domain lowered before it is checked and saved.
- **The login does not check the complexity**: only that the password is not empty and has at most `AUTH.PASSWORD_POLICY.MAX_LENGTH` characters (128 by default; a longer one answers like a wrong password). An account made under an older rule can still log in, and the error never tells what the rule is.
- `npm run setup`, `config check` and the production start check `SUPER_ADMIN.USER_EMAIL` and `SUPER_ADMIN.PASSWORD` with the same rules (the password with the policy), and say what is missing without printing the value.
- The OpenAPI document gives these fields `pattern`, `minLength` and `maxLength` (`x-pattern-flags: "u"` for the password), so a front end validates before it sends.

Until the link is opened, a login answers `401` with `"Incorrect email, user name or password"`: the same text as a wrong password (see section 5). The link is `GET /confirmation_register/{{register_token}}` and works once (`info: "Register Successful"`).

**Step 2. Log in.**

```bash
curl -X POST http://localhost:3000/auth/login \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "email": "ana@example.com", "password": "Valid#Pass1" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "access_token": "<access-token>",
    "refresh_token": "<refresh-token>",
    "screens_access": ["ORGANIZATIONS", "PRODUCTS"]
  },
  "info": "Login Successful"
}
```

| Field | Meaning |
|-------|---------|
| `access_token` | Sent as `Authorization: Bearer ...`. Lives `JWT.MAIN_TOKEN.EXPIRE` (default 1 hour). |
| `refresh_token` | Only used to get a new access token. Lives `JWT.REFRESH_TOKEN.EXPIRE` (default 1 day). |
| `screens_access` | The `ui.*` permissions of the role, as names of screens, so a front end knows which menus to show. The values depend on your roles. |

The access token is a JWT. Its **payload** (the middle part, readable by anybody, never secret) looks like this:

```json
{ "id": "f2481af6-e14c-492f-a1ec-40939be707b8", "email": "ana@example.com", "role": "CUSTOMER",
  "sid": "c9c81557-da96-46f0-bc55-696bb783c41b", "iat": 1795997188, "exp": 1796027188 }
```

`sid` is the id of the session of this login. In a [multi-tenant](multi-tenant.md) app the payload also has `org` and `org_role`.

**Step 3. Refresh.** When the access token expires, send the refresh token in the **body** (never in the URL):

```bash
curl -X POST http://localhost:3000/auth/refresh_token \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "refresh_token": "{{refresh_token}}" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "access_token": "<access-token>" },
  "info": "Refresh Token Successful"
}
```

**Step 4. See my sessions, then log out.**

```bash
curl http://localhost:3000/me/sessions \
  -H "Authorization: Bearer {{access_token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    {
      "id": "c9c81557-da96-46f0-bc55-696bb783c41b",
      "method": "password",
      "organization_id": null,
      "provider": null,
      "two_factor": false,
      "ip_address": "127.0.0.1",
      "user_agent": null,
      "device": null,
      "started_at": "2026-11-30T00:06:28.000Z",
      "last_activity_at": "2026-11-30T00:06:28.000Z",
      "expires_at": "2026-12-01T00:06:28.000Z",
      "ended_at": null,
      "end_reason": null,
      "active": true,
      "current": true
    }
  ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
}
```

| Field | Meaning |
|-------|---------|
| `method` / `provider` | How the session started: `password`, `oauth` (with `provider`), or `switch` (a change of organization). |
| `two_factor` | `true` when the login used the second step ([2FA guide](two-factor.md)). |
| `device`, `user_agent`, `ip_address` | Where it came from (`device` comes from the header `device-info`; without it, it is read from the browser in words, like `Chrome · Windows`). |
| `expires_at` | When the refresh token of this session dies. |
| `ended_at`, `end_reason` | Filled when the session was closed (`logout`, `revoked`, `organization_switched`...). When an administrator suspends or closes the account (`PUT /user/edit`) every session ends at once, with `account_suspended` or `account_closed`; when they set another password, with `password_changed`. |
| `current` | `true` for the session of the token that is asking. |

```bash
curl -X POST http://localhost:3000/auth/logout \
  -H "Authorization: Bearer {{access_token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "refresh_token": "{{refresh_token}}" }'
```

```json
{ "status": { "id": 1, "message": "Success", "http_code": 200 }, "data": null, "info": "Logout Successful" }
```

Right after, the same access token is dead (it does not wait for its `exp`):

```json
{ "status": { "id": 4, "message": "Unauthorized", "http_code": 401 }, "data": null, "info": "Your session is not valid or has expired: sign in again, or renew it with the refresh token" }
```

When the session was closed **on purpose**, the same `401` says why in `data.reason`, so the sign-in page can tell the person (the holder of the token was in that session, so it tells nothing to a stranger):

| `data.reason` | The session ended because |
|---|---|
| `session_closed` | the person closed it from another device (`revoked_by_user`, `logout_all`) |
| `session_closed_by_admin` | an administrator closed it (`revoked_by_admin`) |
| `password_changed` | the password changed or was reset |
| `account_suspended` | an administrator suspended the account |

Any other end (a sign-out of this device, a switch of company, an expired token) answers `"data": null`.

### Social login (OAuth)

With the module `oauth` on and one provider turned on (`OAUTH.PROVIDERS.GOOGLE.ENABLED`, its `CLIENT_ID`, `CLIENT_SECRET` and `REDIRECT_URI`), the front end sends the browser to Tenshi, and Tenshi sends it to the provider. The tokens never travel in a URL: the front end gets a one-time **code** and exchanges it with a POST.

```mermaid
sequenceDiagram
    participant B as Browser (front end)
    participant T as Tenshi
    participant P as Provider (Google...)
    B->>T: GET /auth/oauth/google/start?client_state=VALUE
    T-->>B: 302 to the provider (state, nonce, PKCE challenge)
    B->>P: the person logs in and accepts
    P-->>B: 302 to /auth/oauth/google/callback?code&state
    B->>T: GET /callback
    T->>P: exchange code + PKCE verifier + client secret
    P-->>T: id_token (signed)
    T-->>B: 302 to OAUTH.FRONTEND_REDIRECT_URL?code=ONE-TIME
    B->>T: POST /auth/oauth/exchange { code, client_state }
    T-->>B: access_token + refresh_token
```

The three steps below are real, run against a fake provider that the tests start on `127.0.0.1` (nothing leaves the machine). The Google provider of Tenshi is the same code that talks to Google.

**1. Start** (`GET /auth/oauth/google/start?client_state=<random-value>`, see *Tie the login to the client* below). The answer is a `302` whose `Location` is the login page of the provider with these query parameters:

```json
{
  "location_path": "/authorize",
  "params": {
    "response_type": "code",
    "client_id": "<client-id>",
    "redirect_uri": "http://localhost:3000/auth/oauth/google/callback",
    "scope": "openid email profile",
    "state": "<state>",
    "nonce": "<nonce>",
    "code_challenge": "<code_challenge>",
    "code_challenge_method": "S256",
    "prompt": "select_account"
  }
}
```

**2. Callback.** The provider sends the browser to Tenshi with `code` and `state`. Tenshi answers a `302` to your front end:

```text
http://localhost:3001/oauth/callback?code=<exchange-code>&provider=google
```

If something fails (unknown or reused `state`, the person pressed "cancel"), the redirect carries `?error=invalid_state&provider=google` instead of a code.

**3. Exchange.**

```bash
curl -X POST http://localhost:3000/auth/oauth/exchange \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "code": "{{exchange_code}}", "client_state": "{{client_state}}" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "access_token": "<access-token>",
    "refresh_token": "<refresh-token>",
    "screens_access": ["ORGANIZATIONS", "PRODUCTS"]
  },
  "info": "Login Successful"
}
```

The same code a second time gives `401`: `"The login code expired or was already used: start the login with the provider again"`. A logged-in user can link another provider (see *Link a provider* below), list them with `GET /auth/oauth/identities` and unlink with `DELETE /auth/oauth/:provider`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    { "provider": "google", "email": "ana@example.com", "email_verified": true,
      "created_date": "2026-11-30T00:07:57.000Z", "last_login_at": "2026-11-30T00:07:57.000Z" }
  ],
  "info": "Get Entries Successful"
}
```

#### Tie the login to the client (`client_state`, required)

Every login with a provider carries a `client_state`: a random value that the **client makes and keeps**, and sends twice. It ties the login to the client that began it, so a one-time code that somebody else steals or is handed cannot be exchanged for tokens. The value has 16 to 128 characters of `A-Z a-z 0-9 . _ ~ -`.

```text
GET  /auth/oauth/google/start?client_state=<random-value>
POST /auth/oauth/exchange   { "code": "<exchange-code>", "client_state": "<random-value>" }
```

- **At `start`** it is required: without it, or with a value that is not 16 to 128 URL-safe characters, the answer is `400` with `data.reason` `invalid_client_state`.
- **At `exchange`** it is required and must be the same value: another value, or none, answers `401` (`data.reason` `invalid_code`) and burns the code, like a wrong code.
- Tenshi stores only the SHA-256 of the value (with the exchange code) and never sends it to the provider.
- Linking a provider to an account (`/link` and `link/confirm`) does not use it: it is already tied to the session that asked for it.

**Tenshi Frontend** makes the value, keeps it in `sessionStorage` and sends it for you. A client that is not a web page (a mobile app, a command-line tool) does the same three steps itself:

1. Make a random value with the secure random generator of the platform, before opening the login page.
2. Keep it where the app can read it again (memory while the login is open, or the secure storage of the system) and put it in the `start` address.
3. When the code comes back, send it with the same value to `exchange`; then forget the value.

```ts
// A command-line tool or an app (Node.js): one value per login attempt
import { randomBytes } from "node:crypto";

const clientState = randomBytes(32).toString("base64url");     // 43 characters, URL-safe
const startUrl = `https://api.example.com/auth/oauth/google/start?client_state=${clientState}`;
// 1. Open startUrl in the system browser. 2. The person logs in and the redirect brings back ?code=...
// 3. Send the code with the same value:
const answer = await fetch("https://api.example.com/auth/oauth/exchange", {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-api-key": API_KEY },
  body: JSON.stringify({ code, client_state: clientState }),
});
```

#### Link a provider (tied to the session)

A logged-in user links another provider in three steps. The callback **never links**: it gives a code, and the account is linked only when the session that asked confirms it. If somebody sends their own link to another person, the person who opens it cannot attach their provider account to the sender's account.

```text
POST /auth/oauth/google/link          (JWT)  ->  { "authorization_url": "..." }   the browser opens it
GET  /auth/oauth/google/callback             ->  302 OAUTH.FRONTEND_REDIRECT_URL?code=<link-code>&mode=link&provider=google
POST /auth/oauth/link/confirm         (JWT)  { "code": "<link-code>" }  ->  { "provider": "google" }
```

The link code works once and lives `OAUTH.EXCHANGE_CODE_TTL_SECONDS` (only its SHA-256 is stored). `confirm` links only when the user of the JWT is the one who started the link: otherwise `403` (`link_session_mismatch`), nothing is linked and the code is burnt. Without `OAUTH.FRONTEND_REDIRECT_URL` the callback answers `{ code, mode, provider }` as JSON. In 2.0 the callback of a link redirected with `?linked=<provider>` and linked at once: that redirect is gone (see [UPGRADING](../UPGRADING.md)).

#### One account per provider, and the notice

A user has **one** account per provider (a unique index `(user_id, provider)`). Linking a second Google account answers `409` (`provider_already_linked`); unlink the first one before. When a provider is linked to an account that **already existed** (by verified email at a login, or by confirming a link) its owner gets the email `oauthLinkedEmail`, in their language (`en` or `es`): which provider, when, and what to do if it was not them. A new account created by a social login gets none. The event `oauth.linked` carries `method` (`signup`, `email` or `link`) and the audit keeps it.

#### The codes of the errors

The routes that answer JSON put a stable code in `data.reason` (the text can change or be translated; show your own text for each code). The callback redirects with `?error=<code>`.

| Code | Where | Meaning |
|------|-------|---------|
| `disabled` | start, link (404) | `MODULES.oauth` or `OAUTH.PROVIDERS.<NAME>.ENABLED` is off |
| `unknown_provider` | start, link (404) | no provider is registered with that name |
| `not_configured` | start, link (503) | it is on but has no `CLIENT_ID`, `CLIENT_SECRET` or `REDIRECT_URI` |
| `invalid_client_state` | start (400) | the `client_state` is missing or is not 16 to 128 URL-safe characters |
| `invalid_code` | exchange, confirm (401) | the code is unknown, used, expired, of another kind, or the `client_state` is missing or does not match |
| `link_session_mismatch` | confirm (403) | the link was started by another session |
| `identity_in_use` | confirm (409), `?error=` | that provider account belongs to another user |
| `provider_already_linked` | confirm (409), `?error=` | the account already has an account of that provider |
| `not_linked`, `last_login_method` | unlink (404, 409) | the provider is not linked / it is the only way to log in |
| `account_disabled` | confirm (403), `?error=` | the account is suspended, closed or deleted |
| `access_denied`, `invalid_state`, `provider_error`, `invalid_id_token`, `email_missing`, `email_not_verified`, `signup_disabled`, `role_not_allowed` | `?error=` | the person cancelled, the `state` is not valid, the provider failed, its token failed a check, no verified email, sign-up is off, `OAUTH.DEFAULT_ROLE` is not public |

### Register your own login provider

Providers are a **registry** (Strategy + Registry, the idea of Passport.js and Auth.js): the routes, the accounts, the sessions and the 2FA ask the registry and know no provider by name. Google, GitHub and LinkedIn are registered when `tenshi/oauth` loads. A project adds its own **at startup, before the server starts**, without editing the framework. An OpenID Connect provider takes a few lines, because `OidcProvider` already does the code exchange and the check of the signed `id_token`:

```ts
import { registerOAuthProvider, OidcProvider } from "@TenshiJS/oauth";

registerOAuthProvider({
    name: "example-id",                                  // 2-30 chars: a-z, 0-9, "_" and "-" (the :provider of the routes)
    kind: "oidc",                                     // free text: "oidc", "oauth2"...
    label: "Example ID",                                 // how emails write it (default: the name with a capital)
    issuers: ["https://id.provider.example"],
    authorizationUrl: "https://id.provider.example/authorize",
    tokenUrl: "https://id.provider.example/token",
    jwksUrl: "https://id.provider.example/jwks",
    scopes: ["openid", "email", "profile"],
    create: (settings, dependencies) => new OidcProvider(settings, dependencies.keys, dependencies.fetchImpl),
    // optional: which emails may link or create accounts (default: the "emailVerified" of the adapter)
    // trustsEmail: profile => profile.email !== null,
});
```

Then turn it on like any other: `OAUTH.PROVIDERS.EXAMPLE_ID` (the name in capitals, `-` written `_`) with `ENABLED`, and the environment variables `TENSHI_OAUTH_EXAMPLE_ID_CLIENT_ID`, `TENSHI_OAUTH_EXAMPLE_ID_CLIENT_SECRET` and `TENSHI_OAUTH_EXAMPLE_ID_REDIRECT_URI`. It then answers `/auth/oauth/example-id/start` and the rest, and appears in `oauth_providers` of `GET /app/capabilities`. A provider that is not OpenID Connect (like GitHub) implements `IOAuthProvider` (`authorizationUrl` and `exchangeCode`, which answers an `OAuthProfile`).

The registry refuses a name that is not valid, a **reserved** one (the segments of the routes: `identities`, `exchange`, `link`, `start`, `callback`, `confirm`, `unlink`) and a name registered twice, with an error that says what to change. In production, `StartupGuard` also refuses a provider that is `ENABLED` in the configuration but was never registered (a typo, or `registerOAuthProvider` called too late).

### The password policy

The rules of a password are `AUTH.PASSWORD_POLICY` in the configuration (every key is in [Configuration](../CONFIGURATION.md)), not a regex: a regex cannot say **which** rule failed, check a list of forbidden passwords or look at the name of the person. The email, the description and the language keep their regex in `regex.json`.

| Rule code | Fails when |
|-----------|------------|
| `too_short`, `too_long` | fewer than `MIN_LENGTH` or more than `MAX_LENGTH` characters (counted as characters of any alphabet, not UTF-16 units) |
| `missing_lowercase`, `missing_uppercase`, `missing_digit` | no lowercase letter, uppercase letter or digit (any alphabet) and the matching `REQUIRE_*` is on |
| `missing_symbol` | no symbol and `REQUIRE_SYMBOL` is on. A symbol is anything that is not a letter, a mark, a digit or a space (`- _ . + = ~ ? ¡ €`). An accent apart from its letter is a mark, not a symbol. A space is allowed but is not a symbol |
| `contains_personal_info` | with `BLOCK_PERSONAL_INFO` on: it holds, in any case, the part of the email before the `@` or a part of the first or the last name, as long as that part has 4 characters or more |
| `common_password` | it is in the list of forbidden passwords (below) |
| `custom_rule` | it fails the `PASSWORD_REQUIRED_REGEX` that a project of 1.x or 2.0 changed in its own `regex.json` (it is kept as one more rule; `config check` says the place is now `AUTH.PASSWORD_POLICY`) |

**Where it applies:** register, reset password, and create or edit a user when the body has a password. `npm run setup`, `config check` and the production start check the password of `SUPER_ADMIN` with it (with the email and the name of the administrator). **The login does not apply it**: an old account must still log in.

**What a refused password answers.** `400` in the usual envelope, with the text of the failed rules and their codes in `data`, in the order of the table, so a form can mark each rule of its list:

```json
{
  "status": "Incorrect Regex Validation",
  "data": { "field": "password", "rules": ["too_short", "missing_symbol"] },
  "info": "The password needs at least 8 characters. The password needs a symbol (anything that is not a letter, a number or a space)"
}
```

**`GET /auth/password-policy`** answers the rules for the form. It is public (the API key, no JWT) and never has the list:

```json
{ "min_length": 8, "max_length": 128, "require_lowercase": true, "require_uppercase": true, "require_digit": true,
  "require_symbol": true, "blocks_personal_info": true, "blocks_common_passwords": false }
```

`blocks_common_passwords` is `true` when there is a file or a registered list. The OpenAPI `pattern` of a password field is built from this policy (length and kinds of character, flag `u`); the name of the person and the list cannot be a pattern, so the form asks this endpoint.

**The list of forbidden passwords.** Tenshi ships **no list**: it only has the mechanism, and each project chooses its own.

- `AUTH.PASSWORD_POLICY.BLOCKLIST_FILE`: a text file, one password per line, `#` starts a comment, up to 20 MB. It is read once and again when the configuration reloads. A password is compared in lower case, as it is and also without the digits and symbols it ends with, so `Password123!` falls when `password` is in the list. The list is never written to a log. If the file is missing or cannot be read, `config check` fails and the production start refuses to run.
- A list of the project: register an object with `isBlocked(password): Promise<boolean>` in the composition of your application (in `src/`), for example one that asks a service of leaked passwords. The core never calls the network by itself. If your object throws, the error is logged and that password is not refused (a service that is down must not stop every sign-up).

```ts
import { registerPasswordBlocklist } from "tenshi/security/PasswordBlocklist";
import { createHash } from "crypto";

// Have I Been Pwned "range" API (k-anonymity: only the first 5 characters of the SHA-1 leave your server).
registerPasswordBlocklist({
    async isBlocked(password) {
        const sha1 = createHash("sha1").update(password).digest("hex").toUpperCase();
        const answer = await fetch(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`, { headers: { "Add-Padding": "true" } });
        if (!answer.ok) throw new Error("the range service did not answer");
        return (await answer.text()).split("\n").some(line => line.startsWith(sha1.slice(5)) && Number(line.split(":")[1]) > 0);
    },
});
```

Lists a project may choose (check the licence and the terms of each before you use it; none is included in Tenshi):

| Option | Licence or terms |
|--------|------------------|
| [SecLists](https://github.com/danielmiessler/SecLists) (`Passwords/Common-Credentials`) | MIT |
| The NCSC "top 100k" most used passwords | published by the UK NCSC; read its terms |
| The HIBP "range" service (above) | free API, with its own terms of use |

**What NIST says** (SP 800-63B): length matters more than composition rules, so prefer a longer `MIN_LENGTH` and think about turning the `REQUIRE_*` rules off; at least 8 characters when the account has a second factor and 15 when it does not; do not force periodic changes; check new passwords against a list of common or leaked passwords. `config check --production` warns when `MIN_LENGTH` is below 12.

### Your own account: `/me/profile` and `/me/password`

`/user/*` manages other accounts and needs the `user.*` permissions. A customer needs something else: to edit **its own** profile and to change **its own** password. Those routes need only a JWT (no permission) and always work on the user of the token: an `id` in the body or in the URL is ignored.

`PUT /user/edit` is the route of who manages accounts. On your **own** account it ignores `email` and `password`, as it already ignored the role and the status: a session somebody left open on a shared computer must not be enough to take the account. Use `POST /me/email` and `POST /me/password`, which ask for the current password.

| Route | Body | Answer (`data`) |
|---|---|---|
| `GET /me/profile` | none | `{ id, first_name, last_name, full_name, email, user_name, phone_number, language, profile_picture_url, role, account_status, email_status, news_emails, pending_email }` |
| `PUT /me/profile` | any of `first_name`, `last_name`, `phone_number`, `language`, `profile_picture_url`, `news_emails` (true or false) | the same profile, after the change |
| `POST /me/password` | `{ "current_password": "...", "new_password": "..." }` | `null`, with the message "Your password was changed. Your other sessions were closed" |
| `POST /me/email` | `{ "new_email": "...", "current_password": "..." }` | `{ "pending_email": "..." }`; the email changes when the link of the new address is opened |
| `GET /me/email/confirm/:token` | none (public: the token is the proof) | `null`, with "Your email was changed..." |
| `DELETE /me/email` | none | `{ "pending_email": null }`: cancels the pending change |

`PUT /me/profile`:

- Reads **only** those five fields. The email, the role, the status, the 2FA and everything else of the security are ignored if they come in the body (a test sends them and checks that nothing changed).
- Text fields are trimmed; `first_name`, `last_name` and `language` cannot be empty (the language follows the same `LANGUAGE_MAX_LENGHT_REGEX` as creating a user); an empty text or `null` clears `phone_number` and `profile_picture_url`. The picture is an `http(s)` URL or a path of your server, never `javascript:` or `data:`.
- A field that is not valid answers 400 with `data: { "field": "language" }` and nothing is saved. A body without any of the five fields answers 400.
- It publishes `user.profile_updated` (audited, with the **names** of the fields, never their values).

`POST /me/password`:

1. The current password is checked first. A wrong one answers **400** (never 401: the user is logged in, and a front end that logs out on a 401 would close the session of someone who mistyped) with the same text every time, and counts for the lock of the account like a wrong password of the login (`SERVER.FAIL_LOGIN_MAX_NUMBER`). While the account is locked it answers 429, with `Retry-After` when it opens by itself.
2. The new password follows the [password policy](#the-password-policy) with the email and the name of the user (400 with `data: { "field": "password", "rules": [...] }`, the same as the register), and cannot be the current one (400).
3. The hash is saved, the counters of failed attempts start again and a "forgot password" link sent before stops working.
4. **Every other session of the user ends** (its access and refresh tokens stop at once, in every process); the session of this request goes on, with the same tokens.
5. The event `user.password_changed` (`via: "change"`, a security event) is published and an email (`passwordChanged` template, in the language of the user) tells the owner. The same email goes out when the password is set with the link of "forgot password" and when an admin changes it with `PUT /user/edit`. If you use another channel, subscribe to that event.

An account of a social login that never had a password cannot prove a current one: it sets its first password with the forgot password flow.

`PUT /me/profile` also takes `news_emails` (`true` or `false`): whether the user receives the emails of news (see [Notifications and email](notifications-and-email.md#delivery-state-news-and-unsubscribe)). `false` makes `email_status` `unsubscribed`, `true` makes it `ok`; with `EMAIL.NEWSLETTER` on, the consent of the news goes with it. On an address that bounced or marked an email as spam `true` answers 409 `data: { "reason": "email_undeliverable" }`.

**Every refusal that a screen must tell apart carries `data.reason`**, a stable code (the text can change or be translated, the code does not). `POST /me/password` answers `current_password_wrong` and `same_as_current` (400) and `account_locked` (429). A new rule error of your own should do the same: `{ status, key, reason }` in its `RuleTable` (see `answerRuleError`).

### A clear login that does not open the door to enumeration

`POST /auth/login` answers **401 with the same text** (`Incorrect email, user name or password`) for a wrong password and for an account that does not exist (and takes the same time). **Only when the password is right** does it say why the account cannot enter (OWASP: the reason is safe to say to someone who already proved they own the account):

| Status | `data` | When |
|---|---|---|
| 403 | `{ "reason": "account_not_confirmed" }` | the email was not confirmed yet: use `POST /auth/resend_confirmation` |
| 403 | `{ "reason": "account_suspended" }` | the account is suspended |
| 401 | `{ "reason": "account_locked" }` and `Retry-After` | too many failed attempts (`SERVER.FAIL_LOGIN_MAX_NUMBER`). A **wrong** password on a locked account gets the generic 401 and does not count as one more failure |
| 409 | `{ "reason": "too_many_sessions" }` | `AUTH.SESSIONS.ON_LIMIT` is `refuse_new` and the user already has `MAX_PER_USER` sessions |

`POST /auth/resend_confirmation { "email": "ana@example.com" }` (public) **always answers the same 200** ("If the account exists and is not confirmed yet, a new confirmation email was sent"), whether the account exists, is confirmed or not. It sends a new link only to an account that is still `pending` (the new link replaces the old ones). It is limited per email (over `AUTH.RESEND_CONFIRMATION.MAX_PER_EMAIL` nothing is sent, still the same 200) and per client IP (over `MAX_PER_IP`: 429 `data: { "reason": "rate_limited" }` with `Retry-After`).

`AUTH.REQUIRE_EMAIL_CONFIRMATION` (default `true`): with `false` a new account is active at once, with no link and no email (for projects that do not want the confirmation; `config check --production` warns). `AUTH.REGISTRATION_ENABLED` (default `true`): with `false` `POST /auth/register` answers 403 `data: { "reason": "registration_disabled" }`.

### The policy of sessions (`AUTH.SESSIONS`)

`MAX_PER_USER` is how many sessions a user may have open at the same time: `0` (default) no limit, `1` one session (a login closes the others), `N` at most N. `ON_LIMIT` says what a login does at the limit: `close_oldest` (default) ends the oldest sessions (reason `session_limit`; their tokens stop at once in every process; one security event `session.revoked` each) or `refuse_new` (409 `too_many_sessions`; the open sessions stay). It applies to every way of logging in (password, social login, second step of 2FA). `GET /me/context` has `sessions: { max_per_user, on_limit }` so the screen of sessions can explain it. Two logins at the very same moment can both pass the check; the next login closes the extra one.

### Change of email (`POST /me/email`)

1. `POST /me/email { "new_email", "current_password" }`. The current password proves who asks (a wrong one is the same 400 `current_password_wrong` and counts for the lock). The new address must be a valid email (400 `data: { "field": "new_email", "reason": "invalid_email" }`), not the current one (400 `same_as_current_email`) and not in use (409 `email_in_use`: the user is logged in and proved the password, so this is not an enumeration channel).
2. The email **does not change yet**. The address waits in `pending_email` (`GET /me/profile` shows it) with the SHA-256 of a single-use token (never the token) that expires after `AUTH.EMAIL_CHANGE_TTL_MINUTES` (60). The **new** address gets the link; the **old** one gets a notice with the new address. A second request replaces the first.
3. `GET /me/email/confirm/:token` (the link; public, no JWT and no API key): checks the hash and the expiry, checks again that nobody took the address (409 `email_in_use`, and the change is dropped), changes the email, clears the old reset and activation links, **ends every session** (the link has no session to keep: log in again with the new email, reason `email_changed`), tells the old address and writes the security event `user.email_changed` (`user.email_change_requested` at step 1). A wrong, used or expired link answers 401 `data: { "reason": "link_invalid" }`. The button of the email leads to the front end (`EMAIL.LINKS.CONFIRM_EMAIL`, default `/confirm-email/{token}`); that page calls this route, which answers JSON.
4. `DELETE /me/email` (JWT, no permission) cancels the pending change: it clears the address, the token and the expiry and answers `{ "pending_email": null }` (the same 200 when nothing was pending). The link that was sent stops working.

**When an admin changes the email or the password of somebody** (`PUT /user/edit?id=`), that person gets the same emails (`emailChangedEmail`, `passwordChangedEmail`) at the address the account had **before**. The old one is the one that is surely theirs: a wrong or hostile change would point to the new one. Nobody can turn these emails off; why is in [which notices does your SaaS send](notifications-and-email.md#which-notices-does-your-saas-send).

### What the backend offers: `GET /app/capabilities`

Public (the API key, no JWT) and kept for 5 seconds, so a front end can show before the sign-in only what works:

```json
{ "registration": true, "require_email_confirmation": true, "password_recovery": true, "two_factor": true,
  "oauth_providers": ["github", "google"], "tenancy": "single", "timezone": "America/Costa_Rica",
  "sessions": { "max_per_user": 0, "on_limit": "close_oldest" }, "news_emails": true, "newsletter": false, "languages": ["en", "es", "pt-BR", "zh-CN", "ja"] }
```

`password_recovery` is `true` when the email provider sends (or saves, `outbox`) emails; `two_factor` when `TWO_FACTOR.ENCRYPTION_KEY` is set; `oauth_providers` lists only the providers that are on and configured; `timezone` is the clock of the dates people read (`PLANS.TIMEZONE`), also without billing; `news_emails` when the module `email` is on; `newsletter` when the sign-up has to show the box of the news (`EMAIL.NEWSLETTER.ENABLED`); `languages` are the languages of the emails. It never has a secret, an address of the server or data of a user.
### Register with a plan and with the terms

`POST /auth/register` accepts three more optional fields:

```json
{ "first_name": "Example", "last_name": "Owner", "email": "owner@example.com", "password": "Valid#Pass1",
  "consents": [{ "type": "terms", "version": "2026-01" }, { "type": "privacy", "version": "2026-01" }],
  "plan_intent": { "plan_code": "pro", "price_id": 12 }, "news_emails": true }
```

- **`consents`**: when `PRIVACY.REQUIRED_CONSENTS` is not empty, every required `type` must come with exactly the current `version`. If not: `400` with `data: { "reason": "consents_required", "missing": [{ "type": "terms", "version": "2026-01" }] }` and **nothing is created**. `GET /app/capabilities` has `required_consents` so the form knows what to ask before the first try.
- **`plan_intent`**: the plan the visitor picked on the pricing page (and, on a per-seat price, how many seats: `quantity`, optional). It is saved for the account **after** the registration is committed and it never fails it: an unknown, archived or private plan, a price that is not of that plan or is archived, or seats on a price that is not per seat, is ignored (and logged). The front end reads it back from `GET /me/context` after the login and sends the person to pay. See [Billing](billing.md).
- **`news_emails`**: the answer of the box "I want to get news and offers by email", only with `EMAIL.NEWSLETTER.ENABLED` (`newsletter` of `GET /app/capabilities` says whether to show it). `true` saves the yes with its version and date, `false` leaves the account without news, and without the field the web asks once later. Another value is a `400` with `data: { "field": "news_emails" }`. See [The newsletter](notifications-and-email.md#33-the-newsletter-news-only-for-who-says-yes).

This is the usual practice of SaaS products: recording which version of the terms a person accepted, at the moment they accepted it, and remembering the plan across the sign-up are **industry standard**. See [Privacy](privacy.md) for the consents and what to do when a text changes.

## 3. How it works inside

**The layers.** A request goes `route -> RequestHandlerBuilder -> controller -> service -> repository` ([request lifecycle](../core/request-lifecycle.md)). The routes are in `tenshi/builtin/auth/routers/` (`AuthRoutes`, `OAuthRoutes`, `SessionRoutes`), the controllers in `controllers/` (they only read the request and answer), the rules of the account routes in `services/AuthService.ts` (a refusal is an `AuthRuleError`, answered by `AUTH_RULES` of `utils/AuthErrorRules.ts`) and the logic of a login in `services/SessionService.ts`.

**Register** (`POST /auth/register`):
1. The route builds its handler with the regex rules and the required fields, then calls `AuthController.register`, which calls `AuthService.checkRegistration` and `AuthService.saveRegistration`.
2. The body is read into a `User` by `UserDTO`. Only the allowed fields are copied, so `account_status: "active"` or `role_code` in the body change nothing (no mass assignment). The role is the default role of the database (`ROLES.CLIENT_ROLE`).
3. The password is hashed with bcrypt (cost 10). The user and the consents are saved **in one transaction**.
4. An email with a signed link (`JWT.REGISTER_TOKEN`, 1 day) is sent. The event `user.registered` goes out after the commit.

**Login** (`POST /auth/login`), the heart of the module:

```mermaid
flowchart TD
    A[POST /auth/login] --> B{account locked?}
    B -- yes --> L[401 account locked, header Retry-After]
    B -- no --> C{password right and account active?}
    C -- no --> F[count a failure, 401 same text]
    C -- yes --> D{2FA on, or required by the role?}
    D -- yes --> E[challenge: two_factor_required]
    D -- no --> G[issueSession: open user_sessions row, sign the two JWTs]
    G --> H[event user.logged_in, audit]
```

- `AccountLock` counts wrong passwords. After `SERVER.FAIL_LOGIN_MAX_NUMBER` (3 in the sample file) the account is locked `SERVER.FAIL_LOGIN_LOCK_MINUTES` (15) minutes. A wrong 2FA code counts the same.
- `SessionService.continueLogin` is the **single exit** of every login: password, social login and the second step of 2FA all end in `issueSession`. So the session row, the `sid` claim and the audit event are written in one place.
- `issueSession` resets the failure counter, stores `last_login_at`, opens the row in `user_sessions` and signs both tokens (HS256) with the `sid`.

**Tokens and revocation.** Every request with a JWT goes through `Validations.validateRequireJWT`: it checks the signature, the expiry and that the session was not closed. Closing means writing to the database (`JWT.REVOCATION_STORE = "database"`, the default), so it works with several processes and survives a restart. Logout, "close all" (`POST /auth/logout_all`), a closed session, a password reset and a change of role all end sessions and move a **version stamp** in the table `tenshi_cache_versions`; every process reads the stamp on each authenticated request and forgets what it cached ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)). That is why a closed token stops working at once in the whole cluster, not after the cache expires.

**Refresh.** `POST /auth/refresh_token` checks the signature of the refresh token **and** that its session is still open in the database (never from cache), writes the last activity and returns a new access token. The old `GET /refresh_token/:token` still works for old clients but answers `Deprecation: true`: a token in a URL ends up in access logs.

**Password recovery.** `POST /forgot_password` emails a link, `GET /verify_forgot_password/:token` checks it and `POST /reset_password/:token` sets the new password, ends every session and tells the person by email that the password changed: whoever opens a mailbox can do this, so its owner finds out. `POST /auth/recover_user` unlocks an account locked by too many failures. It never opens an account an admin suspended, nor a closed one: the answer is the same, so nobody learns that the account is suspended, but no email goes out and a link from before stops working.

**Social login** (`OAuthLoginService` + `tenshi/oauth/`):
1. `start` creates a **state ticket** in `auth_tickets` (table of short-lived, single-use values) with a random `nonce` and a PKCE verifier. Only the SHA-256 of the value is stored.
2. `callback` consumes the state (once), sends the `code` plus the PKCE verifier and the client secret to the provider, and verifies the `id_token`: signature against the provider's JWKS (cached), issuer, audience, expiry and nonce.
3. It finds the user: an identity already linked; else a user with the same email **only if the provider says the email is verified**; else a new account with `OAUTH.DEFAULT_ROLE` (only if `OAUTH.ALLOW_SIGNUP`).
4. It issues a one-time `oauth_exchange` ticket (`OAUTH.EXCHANGE_CODE_TTL_SECONDS`, 60 s; with the SHA-256 of the `client_state` of the login) and redirects to the front end. `exchange` consumes it, checks the `client_state` and calls `continueLogin`, so a user with 2FA gets the same challenge as with a password.
5. The callback of a **link** does not link: it issues a one-time `oauth_link` ticket that keeps the person at the provider and the user who asked, and `POST /auth/oauth/link/confirm` links it only for that user (see above). Which providers exist is the job of `OAuthProviderRegistry`; the service never names one.

**Configuration.** Defaults and the full list are in [the configuration reference](../CONFIGURATION.md); the keys of this guide:

| Key | Default | What it does |
|-----|---------|--------------|
| `JWT.MAIN_TOKEN.EXPIRE` / `JWT.REFRESH_TOKEN.EXPIRE` | `1h` / `1d` | Life of the two tokens. |
| `JWT.REVOCATION_STORE` | `database` | `memory` only for one process. |
| `SERVER.FAIL_LOGIN_MAX_NUMBER` / `SERVER.FAIL_LOGIN_LOCK_MINUTES` | `3` / `15` in the sample file | Account lock. |
| `SESSIONS.RETENTION_DAYS` | `180` | Old sessions are purged by a daily job (`0` keeps them). |
| `SESSIONS.ACTIVITY_WRITE_SECONDS` | `300` | The last activity is written at most this often. |
| `MODULES.oauth` and `OAUTH.PROVIDERS.<NAME>.*` | off | Social login; changes apply without a restart. |

**Routes and permissions.** `/auth/*`, `/forgot_password` and the OAuth start, callback and exchange are public (no JWT, API key required except `start` and `callback`). `/me/sessions` needs only a JWT. The admin routes `GET /users/:id/sessions`, `DELETE /users/:id/sessions[/:sessionId]` and `GET /reports/logins` need the permissions `session.read`, `session.revoke` and `session.report`, and you can only close the sessions of users **below your level** ([roles guide](roles-and-permissions.md)). The `users` module adds `/user/get`, `/get_all`, `/add`, `/edit`, `/delete` with the `USER` permissions.

**Refresh token rotation (2.1).** `JWT.REFRESH_TOKEN.ROTATE` is **on by default** (the advice of OWASP for refresh tokens: a stolen token stops working as soon as the real owner refreshes). Every `POST /auth/refresh_token` answers a **new** `refresh_token` and the old one stops working, so **a client must save the new `refresh_token` of every answer** and use it next time:

```json
{ "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "access_token": "<access-token>", "refresh_token": "<new-refresh-token>" } }
```

The session keeps only the SHA-256 of the refresh token it holds (`user_sessions.refresh_token_hash`), never the token. Using an old token again means someone kept a copy: the **whole session is closed** (`end_reason: refresh_token_reused`, a `session.revoked` security event) and the answer is `401`. Two instances of a web may refresh the same token at the same moment, so for `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS` (default 10, at most 60, `0` = strict) the token that was just replaced answers the **same successor** again (with a new access token); the successor is kept encrypted for that window, never as text, and after it a reuse closes the session. The session also slides: each rotation moves its end to `JWT.REFRESH_TOKEN.EXPIRE` from now. `config check` warns when `ROTATE` is off. Turn it off only while you update an app that comes from 1.x and does not save the new token ([UPGRADING](../UPGRADING.md), section 8).

### Several copies of the web or of the backend

Two tabs, two copies of the web behind a load balancer or two backend machines can send the **same** refresh token at the same moment. You do **not** need Redis (nor any shared memory) for this:

- the state lives in the database, in the row of the session (`user_sessions`: the hash of the token it holds, the hash of the previous one and, for `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS`, the successor kept encrypted). Every machine reads the same row, and the rotation is decided by an update of that row, so only one request rotates and the others receive the same successor;
- inside the window (default 10 seconds, at most 60) both requests answer `200` with the **same** `refresh_token`, and the session goes on with it; after the window a reuse closes the whole session (`401`, `refresh_token_reused`);
- `REUSE_GRACE_SECONDS=0` makes it strict (the second request is a reuse).

This is the standard answer of the industry: Auth0 calls it the *Rotation Overlap Period* (`leeway` in its API, "to avoid concurrency issues", only the previous token may be reused inside it; page [Configure Refresh Token Rotation](https://auth0.com/docs/secure/tokens/refresh-tokens/configure-refresh-token-rotation), read on 2026-12-08) and Okta calls it the *Grace period for token rotation* (0 to 60 seconds, default 30, the previous token stays valid for that time; page [Refresh access tokens and rotate refresh tokens](https://developer.okta.com/docs/guides/refresh-tokens/main/), read on 2026-12-08). Tests: `test/e2e/RefreshRotation.e2e.test.ts` (two refreshes with `Promise.all`: same successor and the session goes on; after the window the reuse closes the session) and `test/integration/RefreshRotation.test.ts`.

**A session with no hash is not valid.** Every login writes the hash of its refresh token. A session that has none (the column accepts `null`, but nothing writes it so) cannot say which token is the right one: its refresh answers `401`, the session is closed (the row stays, closing is an update) and the person logs in again.

**The route of 1.x.** `GET /refresh_token/{refreshToken}` puts the token in the URL, where access logs keep it, so it is **off by default** and answers `404`. Turn `AUTH.LEGACY_GET_REFRESH` on only while you move your apps of 1.x to `POST /auth/refresh_token`: then it works and answers `Deprecation: true` and a `Link` to the new route. `config check --production` warns while it is on. It goes away in 3.0.

**One answer for a web.** `GET /me/context` (any signed-in user) returns the user, the role and its level, the active organization, the permissions with their scope, the `ui.*` keys, the modules that are on, the tenancy mode and the locale and theme: the menu and the guards of a web come from one call. It reads the cache of the permissions.

**Several API keys.** `SERVER.API_KEYS` lists `{ id, name, hash, enabled }` (the SHA-256 of each key): one key for the web and one for each mobile app, so a key that leaks is turned off alone. `npm run tenshi apikey create -- --name="Web"` prints the key **once** on your terminal and saves only its hash; `apikey revoke <id>` turns one off. `SERVER.SECRET_API_KEY` still works as one more key. The keys are compared in constant time, and the logs and the audit keep the **id** of the key (`api_key_id`), never its value.

## 4. Why it was built this way

- **One exit for every login.** Password, OAuth and 2FA could each have created tokens. Three copies would drift, and one would forget the session or the audit. A single `issueSession` makes "every login opens a session" true by construction. Cost: the 2FA and OAuth code depend on `SessionService`.
- **Sessions in the database, with the id inside the token.** A JWT alone cannot be taken back before it expires. The `sid` claim lets the server say "this session is closed". The discarded alternative was a short-lived access token with no session table: simpler, but no "close that device" and no login report. Accepted cost: **one extra primary-key read per authenticated request** (the stamps).
- **Cross-process stamps instead of a broker.** A message broker (Redis pub/sub) would be faster but is one more thing to run. A two-row table works with PM2 and no new dependency ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)).
- **The tokens never travel in a URL in the social login.** A `?access_token=` in a redirect lands in browser history and server logs. A one-time code that dies in 60 seconds is safe to leak. Cost: one more request from the front end.
- **The role is part of the account, not of the request.** Registration cannot choose a role; see [ADR 0002](../adr/0002-one-role-per-user.md). The `auth` and `users` modules are core (always on); `oauth` is optional, declared with `defineModule` like every module ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)).

## 5. What it protects

- **No user enumeration.** An unknown email, a wrong password and a pending account all answer `401 "Incorrect email, user name or password"`. An attacker cannot learn which emails exist.
- **Brute force.** Lock after repeated failures (wrong 2FA codes count too), plus rate limits on the 2FA and OAuth routes.
- **Mass assignment.** The DTO copies only allowed fields; the account cannot activate itself or pick a role.
- **Replay and theft.** Revoked sessions stop at once; the refresh token must belong to an open session; links and codes (register, OAuth state, exchange code) are single-use. `consume()` is one `UPDATE ... WHERE used_at IS NULL`, so two requests at the same moment cannot both win ([concurrency](../core/transactions-and-concurrency.md)).
- **OAuth attacks.** `state` (CSRF), `nonce` (replayed id_token), PKCE (stolen code), and the check of signature, issuer and audience. An **unverified provider email** never links or creates an account (it could belong to anybody). The provider's client secret is never logged.
- **Common mistake avoided:** logging the token or sending it in a URL. Logs hide secrets (`maskSecretsForLog`), and the refresh token travels in the body.

## 6. Study the tests

| File | Look for |
|------|----------|
| `test/e2e/AuthAndCrud.e2e.test.ts` | `registers a customer that stays pending until the emailed link (no mass assignment)`, `activates the account once with the emailed link`, `logs in and gets an access token, a refresh token and the screens`, `logout blocks the token with and without the Bearer prefix, and the refresh token sent with it`. |
| `test/e2e/RbacSessions.e2e.test.ts` | `the sessions of a user: listed, one closed alone (its token and refresh stop at once), refresh and logout` and `an administrator lists and closes the sessions of the users below its level`. |
| `test/integration/RbacAndSessions.test.ts` | `a session closed by another process stops its token at once in this one (stamp "sessions")` and `the sessions: open, end one or all, the login report by day...`. |
| `test/e2e/OAuth.e2e.test.ts` | `Google: start -> provider -> callback -> front end code -> exchange -> tokens of a new CUSTOMER`, `the exchange code works once and expires`, `an id_token with another nonce, another signature, issuer or audience`, `an email that is not verified never creates nor links an account`. |
| `test/unit/OAuthProviders.test.ts` | `verifyIdToken: signature (JWKS), iss, aud, exp, nonce` and the key-rotation test `reads the JWKS once, and again for an unknown kid only after a while`. |
| `test/support/FakeOAuthServer.ts` | The fake provider (it signs `id_token`s with a key made by the test). Read it to learn how a provider behaves. |

## 7. For interviews

**Q:** Why have an access token **and** a refresh token?
**A:** The access token is sent on every request, so it must be short-lived: if it leaks, it dies soon. The refresh token is sent rarely (only to renew) and in the body, and in Tenshi it is tied to a session row, so the server can refuse it.

**Q:** A JWT is stateless. How does Tenshi log a user out before the token expires?
**A:** The token carries `sid`. Logout ends that row of `user_sessions` and moves a version stamp in the database; every process checks the stamp on each authenticated request, so the token is refused at once everywhere. The price is one primary-key read per request.

**Q:** Why does a wrong password answer the same text as an unknown email?
**A:** To prevent user enumeration. If the answers differed, an attacker could test which emails have accounts. The same holds for a pending (not yet activated) account.

**Q:** What do `state`, `nonce` and PKCE each defend against in OAuth?
**A:** `state` ties the callback to the browser that started it (CSRF). `nonce` ties the `id_token` to that login (replay of an old token). PKCE ties the authorization `code` to the one who asked for it, so a stolen code is useless without the verifier.

**Q:** Why not put the tokens in the redirect URL after the social login?
**A:** URLs end up in history, proxies and logs. Tenshi redirects with a one-time code that lives 60 seconds and is exchanged with a POST.

## 8. Try it yourself

Start the app (`npm run dev`, with the database of [Getting started](../GETTING-STARTED.md) running), then:

1. Registration needs a real email provider (the `log` provider sends nothing and never writes the link), so for the exercise log in with the sample super admin of `tenshi-config.json` (`SUPER_ADMIN.USER_EMAIL` and `SUPER_ADMIN.PASSWORD`, values for development only) with the `curl` of step 2.
2. Decode the middle part of `access_token` (paste it in any base64url decoder) and find `sid`.
3. Call `GET /me/sessions` and see your session with `current: true`.
4. `POST /auth/logout`, then call `GET /me/sessions` with the same token. You must get `401` ("Your session is not valid or has expired").

To see the social login without any account at a provider, run the e2e test that starts the fake provider (it needs the test database of [TESTING.md](../TESTING.md)):

```bash
npx jest test/e2e/OAuth.e2e.test.ts --runInBand
```

Observe `Google: start -> provider -> callback -> front end code -> exchange -> tokens of a new CUSTOMER` in the list of passing tests.

---
**Previous:** [Modules and the generator](../core/modules-and-generator.md) · **Next:** [Two-factor authentication (2FA)](two-factor.md) · **Index:** [Documentation index](../README.md)
