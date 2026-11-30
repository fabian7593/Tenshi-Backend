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
  -d '{ "first_name": "Ana", "last_name": "Example", "email": "ana@example.com", "password": "Valid#Pass1" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "email": "ana@example.com" },
  "info": "Check your email to activate the account"
}
```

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
| `device`, `user_agent`, `ip_address` | Where it came from (`device` comes from the header `device-info`). |
| `expires_at` | When the refresh token of this session dies. |
| `ended_at`, `end_reason` | Filled when the session was closed (`logout`, `revoked`, `organization_switched`...). |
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
{ "status": { "id": 4, "message": "Unauthorized", "http_code": 401 }, "data": null, "info": "Invalid JWT" }
```

### Social login (OAuth)

With the module `oauth` on and one provider turned on (`OAUTH.PROVIDERS.GOOGLE.ENABLED`, its `CLIENT_ID`, `CLIENT_SECRET` and `REDIRECT_URI`), the front end sends the browser to Tenshi, and Tenshi sends it to the provider. The tokens never travel in a URL: the front end gets a one-time **code** and exchanges it with a POST.

```mermaid
sequenceDiagram
    participant B as Browser (front end)
    participant T as Tenshi
    participant P as Provider (Google...)
    B->>T: GET /auth/oauth/google/start
    T-->>B: 302 to the provider (state, nonce, PKCE challenge)
    B->>P: the person logs in and accepts
    P-->>B: 302 to /auth/oauth/google/callback?code&state
    B->>T: GET /callback
    T->>P: exchange code + PKCE verifier + client secret
    P-->>T: id_token (signed)
    T-->>B: 302 to OAUTH.FRONTEND_REDIRECT_URL?code=ONE-TIME
    B->>T: POST /auth/oauth/exchange { code }
    T-->>B: access_token + refresh_token
```

The three steps below are real, run against a fake provider that the tests start on `127.0.0.1` (nothing leaves the machine). The Google provider of Tenshi is the same code that talks to Google.

**1. Start.** The answer is a `302` whose `Location` is the login page of the provider with these query parameters:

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
http://localhost:4200/oauth/callback?code=<exchange-code>&provider=google
```

If something fails (unknown or reused `state`, the person pressed "cancel"), the redirect carries `?error=invalid_state&provider=google` instead of a code.

**3. Exchange.**

```bash
curl -X POST http://localhost:3000/auth/oauth/exchange \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "code": "{{exchange_code}}" }'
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

The same code a second time gives `401`: `"The login code expired or was already used: start the login with the provider again"`. A logged-in user can link another provider with `POST /auth/oauth/:provider/link`, list them with `GET /auth/oauth/identities` and unlink with `DELETE /auth/oauth/:provider`:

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

**Password recovery.** `POST /forgot_password` emails a link, `GET /verify_forgot_password/:token` checks it and `POST /reset_password/:token` sets the new password and ends every session. `POST /auth/recover_user` unlocks an account locked by too many failures.

**Social login** (`OAuthLoginService` + `tenshi/oauth/`):
1. `start` creates a **state ticket** in `auth_tickets` (table of short-lived, single-use values) with a random `nonce` and a PKCE verifier. Only the SHA-256 of the value is stored.
2. `callback` consumes the state (once), sends the `code` plus the PKCE verifier and the client secret to the provider, and verifies the `id_token`: signature against the provider's JWKS (cached), issuer, audience, expiry and nonce.
3. It finds the user: an identity already linked; else a user with the same email **only if the provider says the email is verified**; else a new account with `OAUTH.DEFAULT_ROLE` (only if `OAUTH.ALLOW_SIGNUP`).
4. It issues a one-time `oauth_exchange` ticket (`OAUTH.EXCHANGE_CODE_TTL_SECONDS`, 60 s) and redirects to the front end. `exchange` consumes it and calls `continueLogin`, so a user with 2FA gets the same challenge as with a password.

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
4. `POST /auth/logout`, then call `GET /me/sessions` with the same token. You must get `401 Invalid JWT`.

To see the social login without any account at a provider, run the e2e test that starts the fake provider (it needs the test database of [TESTING.md](../TESTING.md)):

```bash
npx jest test/e2e/OAuth.e2e.test.ts --runInBand
```

Observe `Google: start -> provider -> callback -> front end code -> exchange -> tokens of a new CUSTOMER` in the list of passing tests.

---
**Previous:** [Modules and the generator](../core/modules-and-generator.md) · **Next:** [Two-factor authentication (2FA)](two-factor.md) · **Index:** [Documentation index](../README.md)
