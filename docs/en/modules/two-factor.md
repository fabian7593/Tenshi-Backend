# Two-factor authentication (2FA)

> **Modules covered:** `auth`
> **Level:** intermediate  ·  **Reading time:** 14 min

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

A password can leak. **Two-factor authentication** asks for a second proof: a 6-digit code that an authenticator app (Google Authenticator, Authy, Microsoft Authenticator...) shows and changes every 30 seconds. The code is a **TOTP** (time-based one-time password): the app and the server compute it from the same secret and the clock, without talking to each other.

It lives in the `auth` module, next to the login ([auth guide](auth.md)). If the person loses the phone, **recovery codes** (10 one-use codes) let them in.

## 2. A small, complete example

The person is logged in (`{{token}}` is its access token) and turns 2FA on in two steps.

**Step 1. Setup.** Tenshi creates a secret, stores it **encrypted** and still **off**.

```bash
curl -X POST http://localhost:3000/auth/2fa/setup \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "otpauth_uri": "otpauth://totp/Tenshi:ana%40example.com?secret=<base32-secret>&issuer=Tenshi&algorithm=SHA1&digits=6&period=30",
    "secret": "<base32-secret>",
    "issuer": "Tenshi",
    "account": "ana@example.com"
  },
  "info": "Add the otpauth URI to your authenticator app (the front end shows it as a QR code), then confirm with a code"
}
```

| Field | Meaning |
|-------|---------|
| `otpauth_uri` | The text a QR code carries. The front end draws it; the app reads it. |
| `secret` | The same secret in Base32, for people who type it instead of scanning. Shown now; never again. |
| `issuer` | The name the app shows (`TWO_FACTOR.ISSUER`, by default `COMPANY.NAME`). |

**Step 2. Confirm** with the first code of the app. This turns 2FA on and gives the recovery codes **once**.

```bash
curl -X POST http://localhost:3000/auth/2fa/confirm \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "code": "123456" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "recovery_codes": [
      "AAAA-BBBB-CCCC",
      "DDDD-EEEE-FFFF",
      "...8 more, 10 in total"
    ]
  },
  "info": "Two-factor authentication is on. Keep the recovery codes in a safe place: they are shown only once"
}
```

The real answer has ten random codes of the shape `XXXX-XXXX-XXXX`; here they are shortened on purpose. `GET /auth/2fa/status` now answers:

```json
{ "data": { "enabled": true, "required_by_role": false, "recovery_codes_left": 10 }, "info": "Get Entry Successful" }
```

**Step 3. The next login has two steps.** The password is right, but there are no tokens yet, only a **challenge**:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "two_factor_required": true, "challenge": "<challenge>", "expires_in": 300 },
  "info": "Enter the code of your authenticator app: POST /auth/2fa/verify with the challenge and the code"
}
```

The client sends the challenge with the code (no JWT needed, only the API key):

```bash
curl -X POST http://localhost:3000/auth/2fa/verify \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "challenge": "{{challenge}}", "code": "123456" }'
```

A right code answers the same body as a normal login (`access_token`, `refresh_token`, `screens_access`; `info: "Login Successful"`). A wrong code:

```json
{
  "status": { "id": 4, "message": "Unauthorized", "http_code": 401 },
  "data": null,
  "info": "Incorrect or expired code: use the current code of your authenticator app or a recovery code"
}
```

**Step 4. A recovery code.** In the same `code` field you can send a recovery code (`AAAA-BBBB-CCCC`). It logs in once; the same code again gives the same `401`, and `recovery_codes_left` drops to `9`.

To turn it off: `POST /auth/2fa/disable` with `{ "password": "...", "code": "..." }` (both are required, so a stolen session alone cannot remove the protection).

## 3. How it works inside

```mermaid
sequenceDiagram
    participant C as Client
    participant A as AuthController
    participant S as SessionService
    participant T as auth_tickets
    C->>A: POST /auth/login (email, password)
    A->>S: continueLogin(user)
    S->>T: issue "two_factor_login" (5 min, hash only)
    S-->>C: two_factor_required + challenge
    C->>A: POST /auth/2fa/verify (challenge, code)
    A->>T: read the challenge (not consumed yet)
    A->>A: verify TOTP (or recovery code)
    A->>T: consume the challenge (one UPDATE)
    A->>S: issueSession(twoFactor = true)
    S-->>C: access_token + refresh_token
```

- **Setup** (`TwoFactorService.startSetup`): a random 20-byte secret (160 bits, the size RFC 4226 recommends). It is encrypted with **AES-256-GCM** (`SecretBox`) using `TWO_FACTOR.ENCRYPTION_KEY`, and the stored text looks like `v1.<iv>.<tag>.<data>`. The **context** `two_factor:<userId>` is bound to the ciphertext, so a secret copied to another user's row does not decrypt.
- **Confirm** (`confirmSetup`): the first right code sets `two_factor_enabled`, and creates 10 recovery codes **in one transaction**. Each code has 12 characters from an alphabet without look-alikes (no `0/O`, `1/I/L`), about 59 random bits, and only its **SHA-256** is stored. A fast hash is enough because the codes are random and long; passwords need bcrypt because people choose guessable ones.
- **Verify** (`verifyTotp`): the code is accepted for the previous, current or next 30-second step (clock drift of the phone) and **never the same step twice** (the last used step is saved in `users.two_factor_last_step`). So a code that someone sees over your shoulder cannot be replayed. The code may contain spaces ("123 456").
- **The challenge** is a row of `auth_tickets` (kind `two_factor_login`, life `TWO_FACTOR.CHALLENGE_TTL_SECONDS`, 300 s). Only its SHA-256 is stored. After `TWO_FACTOR.MAX_ATTEMPTS` wrong codes (5) it is burned and the person must log in again. Consuming it is one `UPDATE ... WHERE used_at IS NULL`, so two parallel `verify` calls cannot both succeed.
- **A role can require 2FA** (`TWO_FACTOR.REQUIRED_ROLES`). Its users get `two_factor_setup_required: true` and a challenge, and finish with the public routes `POST /auth/2fa/enroll` and `POST /auth/2fa/enroll/confirm` (the same setup and confirm, but identified by the challenge). They cannot turn it off (`403`).
- **Events and audit.** `user.two_factor_enabled` and `user.two_factor_disabled` are published after the commit and written to the security audit, together with the failed codes. The secret and the codes never go to the audit.

| Key | Default | What it does |
|-----|---------|--------------|
| `TWO_FACTOR.ENCRYPTION_KEY` | empty | AES key of the secrets. Empty = setup answers `503`. **Changing it makes every secret unreadable.** Use `TENSHI_TWO_FACTOR_ENCRYPTION_KEY`. |
| `TWO_FACTOR.ISSUER` | `COMPANY.NAME` | Name shown in the app. |
| `TWO_FACTOR.CHALLENGE_TTL_SECONDS` | `300` | Life of the challenge. |
| `TWO_FACTOR.MAX_ATTEMPTS` | `5` | Wrong codes per challenge. |
| `TWO_FACTOR.REQUIRED_ROLES` | `[]` | Role codes that must use 2FA. |
| `TWO_FACTOR.RECOVERY_CODES` | `10` | Codes created (max 50). |
| `TWO_FACTOR.RATE_LIMIT.*` | on, 10 per 60 s | Limit of every 2FA `POST`: per user with JWT, per client IP without it. |

All of them are applied live (no restart). The full table is in [the configuration reference](../CONFIGURATION.md).

**Routes.** With a JWT: `GET /auth/2fa/status`, `POST /auth/2fa/setup`, `/confirm`, `/disable`. Without a JWT, with a challenge: `POST /auth/2fa/verify`, `/enroll`, `/enroll/confirm`. They need no role permission: they only touch the data of the user that calls.

## 4. Why it was built this way

- **TOTP, not SMS.** TOTP follows the public RFCs 4226 and 6238, needs no provider and no money, works offline and cannot be stolen by SIM swapping. Discarded: SMS codes (cost, delivery, SIM swap) and e-mail codes (then the mailbox is the only factor). Accepted cost: the person must install an app.
- **The secret is encrypted, not hashed.** The server must **read** the secret to compute the code, so a hash is useless. Encryption with a key that lives in the configuration (not in the database) means a leaked copy of the `users` table does not give the secrets. Cost: if the key is lost or changed, every secret is lost; see the warning in `TWO_FACTOR.ENCRYPTION_KEY`.
- **Recovery codes are hashed, not encrypted.** They only need to be *compared*, so storing the hash is stricter.
- **A wrong 2FA code counts as a wrong password** (the same `AccountLock` as the login, see the [auth guide](auth.md)). Otherwise knowing the password would give unlimited tries at a 6-digit code (1 in 1,000,000 each).
- **The challenge is a ticket in the database, not a short JWT.** A JWT cannot be revoked after its use; a row can be consumed exactly once, in every process of a cluster. This is the same table the OAuth flow uses.
- **The login flow stays one exit** (`SessionService.issueSession`), so a session opened after 2FA is marked `two_factor: true` and appears in the audit like any other.

## 5. What it protects

- **Stolen password.** Without the phone (or a recovery code) the login stops at the challenge.
- **Brute force of the code.** The challenge dies after 5 failures, each failure counts toward the account lock, and the routes have a rate limit.
- **Replay.** A step is never accepted twice; a challenge and a recovery code work once.
- **Leaked database.** Secrets are AES-GCM ciphertext bound to their user; recovery codes are hashes; the challenge value is a hash.
- **Tampering.** GCM authenticates: a changed ciphertext fails to decrypt instead of giving a wrong secret.
- **Common mistake avoided:** showing the secret again later. After step 1 the secret is never returned; to change the phone, turn 2FA off (with password and code) and set it up again.
- **Missing key.** With no encryption key the setup answers `503` with the key to set, and the real reason goes to the server log, not to the client.

## 6. Study the tests

| File | Look for |
|------|----------|
| `test/unit/Totp.test.ts` | `HOTP (RFC 4226, appendix D)` and `TOTP (RFC 6238, appendix B)` use the **official test vectors**. In `verifyTotp: window of ±1 step and no reuse` read `never accepts the same step (or an older one) twice`. |
| `test/unit/SecretBoxAndCodes.test.ts` | `encrypts to a different text each time and decrypts back`, `refuses another owner, another key and a changed value`, and in `recovery codes` the alphabet and the hash that ignores case, spaces and dashes. |
| `test/e2e/TwoFactor.e2e.test.ts` | `setup answers the otpauth URI (2FA stays off), confirm turns it on with 10 recovery codes` (also checks the secret is stored as `v1.` ciphertext); `a login with 2FA answers a challenge, not the tokens; verify gives the tokens once`; `a recovery code logs in once`; `a challenge is burned after TWO_FACTOR.MAX_ATTEMPTS wrong codes; wrong codes count for the account lock`. |
| same file | `a role in TWO_FACTOR.REQUIRED_ROLES must set it up before its first session, and cannot turn it off`, `disable needs the password and a code...`, `without TWO_FACTOR.ENCRYPTION_KEY the setup says what to set (503)` and `the audit has the 2FA changes and the failed codes; the secret is never in it`. |

## 7. For interviews

**Q:** How does a TOTP code work if the phone and the server never talk?
**A:** Both compute `HMAC(secret, floor(unixTime / 30))` and keep 6 digits (RFC 6238 over RFC 4226). They agree because they share the secret and roughly the same clock; the server accepts one step before and after for clock drift.

**Q:** Why encrypt the TOTP secret instead of hashing it like a password?
**A:** The server needs the secret itself to compute the expected code, so it must be reversible. Tenshi uses AES-256-GCM with a key outside the database and the user id as associated data, so a database leak alone is not enough and a secret cannot be moved to another account.

**Q:** What stops someone who sees one valid code from using it again?
**A:** The server saves the last accepted step in `two_factor_last_step` and refuses the same step or an older one. Without it, the code would be valid for up to 90 seconds of replay.

**Q:** Why are recovery codes stored as SHA-256 and not bcrypt?
**A:** They are random, 12 characters from 31 symbols (about 59 bits), so an attacker cannot guess them offline in a useful time; a fast hash is enough. Passwords are chosen by people, so they need a slow hash.

**Q:** Why is the 2FA challenge a database row and not a signed token?
**A:** A row can be consumed exactly once with one atomic `UPDATE` across all processes and can count failed attempts. A signed token is valid until it expires and cannot count tries.

## 8. Try it yourself

The algorithm is proved with the RFC vectors, no database needed:

```bash
npx jest test/unit/Totp.test.ts test/unit/SecretBoxAndCodes.test.ts
```

Observe `never accepts the same step (or an older one) twice` and `refuses another owner, another key and a changed value` in the list of passing tests.

To see the whole flow, start the app (`npm run dev`), log in as a user, call `POST /auth/2fa/setup` and paste `otpauth_uri` into a free QR generator or type `secret` into an authenticator app. Confirm with the code and keep the recovery codes. Log in again and notice that you get a `challenge` instead of tokens. Then answer `POST /auth/2fa/verify` first with a wrong code (`401`) and then with a right one. Finally log in again and use one recovery code: `GET /auth/2fa/status` shows `recovery_codes_left: 9`.

---
**Previous:** [Authentication and OAuth](auth.md) · **Next:** [Roles and permissions](roles-and-permissions.md) · **Index:** [Documentation index](../README.md)
