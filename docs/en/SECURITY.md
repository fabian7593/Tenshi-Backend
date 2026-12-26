# Security

What protects a SaaS made with Tenshi, told as ten attacks and what answers each one. Then: the line of guards that every request goes through, what changes with several processes or servers, where each event is written, and what is up to you. The answers of this page come from running the attacks against a real app made with the generator.

To report a problem of Tenshi itself, follow the [security policy](../../SECURITY.md).

## Contents

- [Ten attacks and their answers](#ten-attacks-and-their-answers)
- [The line of guards](#the-line-of-guards)
- [The limits](#the-limits)
- [Several processes or servers](#several-processes-or-servers)
- [The audit and the logs](#the-audit-and-the-logs)
- [Before you go live](#before-you-go-live)
- [The attacks are also tests](#the-attacks-are-also-tests)
- [What is up to you](#what-is-up-to-you)

## Ten attacks and their answers

| # | The attack | What Tenshi answers | Why | More |
|---|---|---|---|---|
| 1 | 1,500 requests in one second | `429` from request 1,201 on, with `Retry-After` | The rate limit counts by address | [The limits](#the-limits) |
| 2 | Guess the password of a person | The account closes for 15 minutes at the third mistake. Not even the right password gets in | `SERVER.FAIL_LOGIN_MAX_NUMBER` and `FAIL_LOGIN_LOCK_MINUTES`. While somebody guesses, the answer is the same whether the email exists or not | [Authentication](modules/auth.md) |
| 3 | Steal the session and use a spent renewal key | `401`, and the whole session closes | Each `refresh_token` works once (`JWT.REFRESH_TOKEN.ROTATE`). A spent one means that two people have it | [Authentication](modules/auth.md) |
| 4 | Somebody of the team deletes without permission | `403` | Each route says which permission it asks for (`isValidateRole`). Nobody can give a role like their own or higher, nor a permission they do not have | [Roles and permissions](modules/roles-and-permissions.md) |
| 5 | Another company guesses the number of a record | `404`, as if it did not exist | A `403` would already be a clue. The repository adds the company to every query, and with no company the query does not run (`TENANT_REQUIRED`) | [Multi-tenant](modules/multi-tenant.md) |
| 6 | Write SQL in the search box | 0 results | What the person writes travels apart, as a value (`?`), and never as part of the order | [Testing](TESTING.md#the-convention-tests) |
| 7 | Send an extra field, such as `tenant_id` | It is ignored | Only the fields that your DTO declares get in | [Request lifecycle](core/request-lifecycle.md) |
| 8 | A fake page calls your backend | The browser does not give it the answer | It is not in `SERVER.CORS.ALLOWED_ORIGINS` | [Configuration](CONFIGURATION.md) |
| 9 | A document with an order hidden for the AI | It is read as data, not as an order | The text from outside is fenced. The AI only uses what that person could use, and to send something outside it waits for a person to say yes | [Guardrails](modules/guardrails.md) |
| 10 | A fake payment notice | `400`, with nothing changed | It does not have the signature of the provider. And a repeated charge is not charged twice: each payment has its own `Idempotency-Key` | [Payments](modules/payments.md) |

The password is never stored: what is stored is its hash (`bcrypt`), which cannot be turned back into the password. A second step with a code of the phone can be asked for by role ([Two-factor](modules/two-factor.md)). Each person sees where their account is open and closes the one they do not know.

## The line of guards

In programming they are called **middleware**: code that runs before yours. They always go in the same order (`tenshi/app/App.ts`), and if one says no, the request ends there and your code never hears of it.

| Order | Guard | What it looks at |
|---|---|---|
| 1 | `RequestIdMiddleware` | Gives the request a number. The audit, the logs and the answer carry it |
| 2 | `CorsHandlerMiddleware` | Which page it comes from |
| 3 | `express.json({ limit: '1mb' })` | That it is not too heavy |
| 4 | `RateLimitMiddleware` | How many this address has already made |
| 5 | `StartMiddleware` | The key of the app, the session and the company |
| 6 | `isValidateRole("PATIENT")` | In your route: whether this person has the permission |

Between them are the health routes, the maintenance mode, the signed body of the payment webhooks and the security headers (Helmet). The full trip of a request is in [Request lifecycle](core/request-lifecycle.md).

## The limits

Each door has its own limit, on top of the general one. These are the values of the template; all of them are in `tenshi-config.json` and change without a restart.

| Door | Requests in a minute | Option |
|---|---|---|
| The whole app, by address | 1,200 | `SERVER.RATE_LIMIT` |
| Signing in, registering and recovering a password, by address | 60 | `SERVER.SIGN_IN_RATE_LIMIT` |
| The AI, by person | 30 | `AI.RATE_LIMIT` |
| The second step | 10 | `TWO_FACTOR.RATE_LIMIT` |
| Signing in with Google and others | 30 | `OAUTH.RATE_LIMIT` |
| The notices of the payment provider | 120 | `PAYMENTS.WEBHOOK_RATE_LIMIT` |
| The MCP server, by person | 60 | `MCP.SERVER.RATE_LIMIT` |

**Which number do I choose?** The people of an office share one address, and a page of Tenshi Frontend asks for about 25 requests. 1,200 is about 48 pages a minute for one office. For a bigger office, 25 × the pages that they open in a minute. Behind a proxy, set `SERVER.TRUST_PROXY`, or every visitor counts as one address.

## Several processes or servers

Each process has its own memory. If the limit is counted there, with four processes the attacker has four times more attempts: 4 × 1,200 = 4,800. So what matters lives outside, where all of them see it:

| What | Where | Option |
|---|---|---|
| The closed sessions | The database (this is the default) | `JWT.REVOCATION_STORE`: `"database"` |
| The counter of the limits | The database | `SERVER.RATE_LIMIT.STORE`: `"database"` |
| The cache | Redis | `CACHE.DRIVER`: `"redis"`, and its address in `TENSHI_REDIS_URL` |
| Scheduled tasks | A lock, so each one runs in a single place | Nothing to set |

With one process, leave the defaults: it is faster and there is nothing to share. With two or more, on one server or on several, change the counter and the cache. The rest is in [Deployment](DEPLOYMENT.md#shared-state-with-several-processes).

## The audit and the logs

They are two different things:

| | The audit | The logs |
|---|---|---|
| It answers | Who did what, when and from where | What happened inside the server |
| Example | "Somebody failed to sign in with this account five times" | A warning, an error and its trace |
| You look there | When you have to know who | When something does not work |
| How long | A year; security, two (`AUDIT.RETENTION_DAYS`, `AUDIT.SECURITY_RETENTION_DAYS`) | Until you clean them: the table grows, so plan it |

Security events are written always, even with `AUDIT.ENABLED` off. The passwords, the tokens and the codes come out covered (`"***"`). Every line has the number of its request, so one number brings the whole story together. More in [Audit and logs](modules/audit-and-logs.md).

## Before you go live

The most common mistake is to go live with the configuration of the tests. In production, Tenshi does not start with it: it says what is missing by name and never shows a value. Ask before you deploy:

```bash
npm run tenshi config check -- --env=prod
```

## The attacks are also tests

They run with each change that you push. If a door is left open, a test fails:

| Attack | Test |
|---|---|
| Too many requests | `test/unit/RateLimitMiddleware.test.ts` |
| The session and the roles | `test/e2e/RbacSessions.e2e.test.ts` |
| Another company | `test/e2e/TenancyIsolation.e2e.test.ts` |
| SQL glued to text | `test/unit/SqlInjectionGuard.test.ts` |
| Several processes | `test/integration/ClusterState.test.ts` |
| The configuration of the tests in production | `test/unit/StartupGuard.test.ts` |
| Orders for the AI | `test/unit/OwaspLlmTop10.test.ts` |

`SqlInjectionGuard` reads the source code: it fails if anybody builds a query by pasting a value inside the text.

## What is up to you

No system is one hundred percent safe. The outside is yours:

- **HTTPS**, with your provider or your proxy.
- **Backups** of the data and, in another place, of the encryption keys.
- **Updates** of Tenshi, of its packages and of the server.
- **The second step** for whoever manages the platform.

The complete list is in the [security policy](../../SECURITY.md#hardening-checklist-for-operators).

---

**Previous:** [Deployment](DEPLOYMENT.md) · **Next:** [Testing](TESTING.md) · **Index:** [Documentation index](README.md)
