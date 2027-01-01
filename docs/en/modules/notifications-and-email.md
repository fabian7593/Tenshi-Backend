# Notifications and email

> **Modules covered:** `notification`, `email`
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

The **email service** sends emails through one provider of your choice (SMTP, Resend, Brevo, or `log` to send nothing). The **notification** module keeps notification templates ("order shipped") and what each user received.

Together they cover the usual need: tell a user something in the app (a notification row) and, if the user allows it, by email.

## 2. A small, complete example

The administrator creates a notification template, sends it to a user, and sends a free email. In the development setup the provider is `log`, so no email really leaves.

**Step 1, create the template.** `required_send_email` says that this notification also goes by email.

```bash
curl -X POST http://localhost:3000/notification/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "ORDER_SHIPPED", "subject": "Your order shipped", "email_message": "Your order is on its way", "required_send_email": true }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 179,
    "code": "ORDER_SHIPPED",
    "type": "GENERAL",
    "subject": "Your order shipped",
    "email_message": "Your order is on its way",
    "notification_message": "",
    "another_message": "",
    "required_send_email": 1,
    "email_template": null,
    "action_text": null,
    "action_url": null,
    "language": "en",
    "text_from_email_message_json": 0,
    "created_date": "2026-11-30T00:08:37.000Z"
  },
  "info": "Insert Entry Successful"
}
```

(The captured code had a test prefix; here it is shortened.)

| Field | Meaning |
|---|---|
| `code` | The name of the template. Other code finds it by this. A code has one version per language. |
| `subject`, `email_message` | The texts of the email. `notification_message` and `another_message` are for the in-app notification. |
| `required_send_email` | `1`: this kind of notification is also sent by email. |
| `email_template` | The HTML template to use; `null` means the generic one. |
| `language` | The language these texts are written in. Defaults to `SERVER.DEFAULT_LANGUAGE`; you can [add versions in other languages](#a-notification-in-several-languages). |
| `text_from_email_message_json` | `1`: take subject and texts from the language JSON files instead of the row. |

**Step 2, give it to a user.** The texts that you leave out come from the template.

```bash
curl -X POST http://localhost:3000/usernotification/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "user_receive_id": "01e5c477-744e-4fee-89c0-c821ee8c4002", "notification_code": "ORDER_SHIPPED" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 183,
    "user_send": null,
    "user_receive": "01e5c477-744e-4fee-89c0-c821ee8c4002",
    "notification": "ORDER_SHIPPED",
    "payload": null,
    "subject": "Your order shipped",
    "another_message": "",
    "email_message": "Your order is on its way",
    "notification_message": "",
    "is_read": false,
    "created_date": "2026-11-30T00:08:37.000Z"
  },
  "info": "Insert Entry Successful"
}
```

The answer has only the ids of the users, never their rows. The user marks it as read with `PUT /usernotification/is_read?id=183`.

**Step 3, a free email** to one user:

```bash
curl -X POST http://localhost:3000/email/send_email \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "email": "ana@example.com", "subject": "Hello", "body_message": "Welcome to the app" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": null,
  "info": "Send Mail Successful"
}
```

An email that is not an account gives 404. `POST /email/send_email_all_users` sends to every **active** user that matches the query filters (`gender`, `country_code`, `role`, `first_name`, `last_name`); the body has `subject` and `body_message`.

## 3. How it works inside

**Two layers.** The routes are the thin part. The real email work is in the core, `tenshi/services/EmailServices/`, so any module (auth, notification...) can send an email.

```mermaid
flowchart LR
    R[Route / event] --> N[sendEmailAndUserNotification]
    N --> P{User preferences allow email?}
    P -->|yes| T[getEmailTemplate: HTML + language + variables]
    T --> S[EmailService.sendEmail]
    S -->|USE_QUEUE false| X[Transporter]
    S -->|USE_QUEUE true| Q[(Queue job email.send)]
    Q --> X
    X --> SMTP[smtp] & RES[resend] & BRE[brevo] & LOG[log]
    N --> U[(user_notifications row)]
```

**Adapter and Factory.** The same pattern as the database adapters (see [PATTERNS](../PATTERNS.md)):

| Piece | File |
|---|---|
| The interface `IEmailTransporter { sendMail(options): Promise<boolean> }` | `tenshi/services/EmailServices/Interfaces/IEmailTransporter.ts` |
| One class per provider | `tenshi/services/EmailServices/Transporters/` (`SmtpTransporter`, `ResendTransporter`, `BrevoTransporter`, `LogTransporter`) |
| The factory, which reads `EMAIL.PROVIDER` | `tenshi/services/EmailServices/EmailTransporterFactory.ts` |
| The service (a singleton) | `tenshi/services/EmailServices/EmailService.ts` |

**Providers and configuration** (see [CONFIGURATION](../CONFIGURATION.md)):

| `EMAIL.PROVIDER` | Needs | Notes |
|---|---|---|
| `smtp` (default) | `HOST`, `PORT` (587), `SECURE`, `AUTH_USER`, `AUTH_PASSWORD` | Any SMTP server. No provider is built in. |
| `resend` | `RESEND_API_KEY` | HTTP API, no SDK, with a timeout. |
| `brevo` | `BREVO_API_KEY` | HTTP API v3, the key only in the `api-key` header. |
| `log` | nothing | Sends nothing. It renders the email (a broken template still fails) and counts. |
| `outbox` | nothing (`OUTBOX_DIR`, default `./.tenshi/outbox`) | **The recommended way to try emails in local development.** Sends nothing; saves each email as `<date>_<recipient>_<subject>.html` (open it in a browser and click the confirmation or reset link) and `.eml` (open it in a mail client). The log only says where the file is, never the body. The production startup guard refuses it, and `npm run tenshi config check` explains why. |

**Local mail catcher as an alternative.** [Mailpit](https://mailpit.axllent.org) is an external tool that receives SMTP and shows a web inbox: run it yourself, then use `EMAIL.PROVIDER: "smtp"` with `HOST: "127.0.0.1"`, `PORT: 1025` and `SECURE: false`. Tenshi does not install or start it.

Other keys: `EMAIL_FROM` (default `no-reply@example.com`; it may be `Name <address>`) and `USE_QUEUE` (default `false`). Secrets come from the environment (`TENSHI_EMAIL_AUTH_USER`, `TENSHI_EMAIL_AUTH_PASSWORD`, `TENSHI_EMAIL_RESEND_API_KEY`, `TENSHI_EMAIL_BREVO_API_KEY`, `TENSHI_EMAIL_FROM`), never from the config file in the repository.

**A provider without its settings becomes `log`**, with a warning once at startup that names the missing key (never its value). Nothing is sent by surprise, and the app never crashes because of the email configuration. An unknown provider name does throw.

### Delivery state, news and unsubscribe

Every account has `users.email_status`, and every email declares its **category** (`IEmailOptions.category`, `"transactional"` by default). `EmailService` checks the state of the address before it sends:

| `email_status` | `transactional` (account and security: confirmation, reset, notices) | `news` (news and marketing) |
|---|---|---|
| `ok` (default) | sent | sent |
| `unsubscribed` (the user asked for no news) | sent | **not sent** |
| `complained` (the user marked an email as spam) | sent | **not sent** |
| `bounced` (a hard bounce: the address does not receive) | **not sent** | **not sent** |

What is not sent is not an error: `sendEmail` answers `false`, the queue job ends (it is not retried), and `EmailService.metrics()` counts it (`suppressed`, by reason and by category; the log never has the address). An address that is not an account is never suppressed.

**Sending a `news` email from your project** (there is no scheduler or campaign tool in Tenshi: that is your business logic):

```ts
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import { unsubscribeHeaders, unsubscribeUrl } from "@TenshiJS/services/EmailServices/Unsubscribe";

await EmailService.getInstance().sendEmail({
    toMail: user.email,
    subject: "What is new this month",
    message: html,                                   // put unsubscribeUrl(String(user.id)) in a visible link of the body
    category: "news",                                // skipped when the user unsubscribed, complained or bounced
    headers: unsubscribeHeaders(String(user.id)),    // List-Unsubscribe and List-Unsubscribe-Post (RFC 8058)
});
```

`POST /email/send_email_all_users` (administrators) is already a `news` email. **One-click unsubscribe:** the link is signed (HMAC with a key derived from `JWT.FORGOT_PASS_TOKEN.SECRET_KEY`, no new secret; it does not expire, an old email must still work) and public (no JWT, no API key):

| Route | What it does |
|---|---|
| `GET /email/unsubscribe/:token` | A small page in the language of the user with the state and one button. It **changes nothing** (a mail scanner that opens the link unsubscribes nobody). `Accept: application/json` gives the state as JSON |
| `POST /email/unsubscribe/:token` | The one click of RFC 8058 (`List-Unsubscribe=One-Click`): `ok` becomes `unsubscribed`. 200 `data: { email_status, subscribed, language }` (a page for a browser) |
| `POST /email/resubscribe/:token` | `unsubscribed` becomes `ok` |

In the email it is a button of its own under the message ("Unsubscribe"), and every `news` email has it. A link that is not ours answers 401 `data: { "reason": "link_invalid" }`. `bounced` and `complained` are facts of the provider: no link and no switch can undo them. The user can also switch news on and off in `PUT /me/profile` (`news_emails`, see [auth](auth.md)). Every change of the state is audited (`user.email_status_changed`).

**Webhooks of the provider (bounces and complaints).** `POST /email/webhooks/:provider` is public: the signature of the provider is the proof, checked over the exact bytes received (the route keeps the raw body). Tenshi brings `resend`, which signs with **Svix**: it checks `svix-id`, `svix-timestamp` (at most 5 minutes old) and `svix-signature` (HMAC-SHA256 with the secret `EMAIL.RESEND_WEBHOOK_SECRET`, `TENSHI_EMAIL_RESEND_WEBHOOK_SECRET`, compared in constant time). In the dashboard of Resend point the webhook to `<backend>/email/webhooks/resend` with the events `email.bounced` and `email.complained`. A **permanent** bounce makes the account `bounced`, a complaint `complained` (a complaint is never lowered to a bounce); a temporary bounce, a delivery or an opening change nothing. Answers: 200 `data: { events, updated }`, 401 `data: { "reason": "invalid_signature" }`, 400 `invalid_body`, 404 unknown provider, 503 without the secret.

**Another provider (for example Brevo):** write a class that implements `IEmailWebhookProvider` (`name`, `isConfigured()`, `verify(request)`, `parse(request)` returning `{ status: "bounced" | "complained", email }[]`) and register it at startup with `registerEmailWebhookProvider(new BrevoWebhookProvider())`: the route `POST /email/webhooks/brevo` exists from then on. See `ResendWebhookProvider` for the shape.

**Sending.** `EmailService.sendEmail(options)` never throws: a failure is logged and the method answers `false`. Every email is **multipart** (HTML and a plain-text version made from the HTML by `PlainText.ts`). The `From` header is built so a name cannot inject another header (`buildFromHeader`).

**The queue option.** With `EMAIL.USE_QUEUE=true` the email becomes a job `email.send` of the durable queue (see [Queue and jobs](queue-and-jobs.md)) and `sendEmail` answers `true` once the job is written. The worker sends it and retries with backoff when the provider fails, so a provider that is down for a while loses no email. If the job cannot be written (for example the queue module is not installed), the method answers `false`.

**Changing the provider without a restart.** A reload of the configuration (see [Platform](platform.md)) builds the transporter again (`EmailService.refreshFromConfig`), unless the application set its own with `EmailService.useTransporter(...)`.

**The emails of Tenshi (one design for all).** Every email is built from one base layout (`tenshi/services/EmailServices/Layout/EmailLayout.ts`): a dark header with the brand, a light card, a button with an automatic text color, the link in plain text under the button, and a footer that says why the person got the email. It is made for mail clients: tables, inline CSS, 600 px at most, no script, a logo that is optional, a plain-text version of every email and a dark mode where the client supports `prefers-color-scheme`. `EMAIL.BRAND` changes the look (see [CONFIGURATION](../CONFIGURATION.md)); `npm run tenshi config check` validates the colors and their contrast.

The catalog (`tenshi/services/EmailServices/EmailCatalog.ts`) lists the emails. Each one has a category (`transactional` or `news`, see above) and its texts in `emailMessages.<language>.json` (`<id>Subject`, `<id>Title`, `<id>Message`, `<id>Button`...), in the language of the user:

| Group | Emails (id) | Sent when |
|---|---|---|
| Account | `registerEmail`, `registerExistingEmail`, `recoverUserByEmail` | register, a register with an email that exists, resend of the confirmation |
| Account | `welcomeEmail` | the account is confirmed (`EMAIL.WELCOME_EMAIL`, off by default) |
| Account | `accountCreatedByAdminEmail` | an admin creates a user (`POST /user/add`, where the password is optional): a link to choose its own password, which lasts as long as the one of the register (`JWT.REGISTER_TOKEN.EXPIRE`) and also confirms the email |
| Password | `forgotPasswordEmail`, `passwordChangedEmail` | forgot password; the password changed: by the person, with the link of "forgot password" or by an admin |
| Email | `emailChangeConfirmEmail`, `emailChangeRequestedEmail`, `emailChangedEmail` | the three steps of `POST /me/email`; the last one also when an admin changes the email, to the address the account had |
| Security | `twoFactorEnabledEmail`, `twoFactorDisabledEmail` | 2FA on and off |
| Security | `accountLockedEmail` | the failed attempt that reaches `SERVER.FAIL_LOGIN_MAX_NUMBER` |
| Security | `newDeviceLoginEmail` | a login from a device not seen before: another browser family or system, not another version (`EMAIL.NEW_DEVICE_ALERT`, off by default) |
| Security | `oauthLinkedEmail` | a login provider (Google, GitHub...) was linked to an account that already existed; always on |
| Security | `recoveryCodesRegeneratedEmail` | for your code: Tenshi has no route that regenerates the codes yet |
| Privacy | `accountDeletedEmail` | `DELETE /privacy/account` (to the address the account had) |
| Privacy | `dataExportReadyEmail` | for your code: the export of Tenshi is synchronous, a project with an asynchronous export sends it |
| Organizations | `organizationInvitationEmail` | `POST /organization_invitation/add` and `POST /organization_invitation/:id/resend` (not with `send_email: false`: then the route only answers the link) |
| Payments | `paymentReceiptEmail` | a payment succeeded, with its PDF (`PAYMENTS.RECEIPTS.EMAIL`; [Payments 3.2](payments.md#32-receipts-and-the-trial-setup)) |
| Notifications | `notificationEmail` | `sendEmailAndUserNotification` and `POST /email/send_email` (the default template) |
| News | `newsEmail` | `POST /email/send_email_all_users`: with the one-click unsubscribe |

The security emails end with "if it was not you" and what to do. To send one from your code: `sendTemplatedEmail("welcomeEmail", to, language, { userName })` (`tenshi/services/EmailServices/SendTemplatedEmail.ts`; it never throws). To add your own, `registerEmailDefinition({ id, group, category, link?, sample })` and its texts in your own `emailMessages` files. `renderEmail(id, language, variables)` answers `{ subject, html, text, url, headers }` without sending.

**Where the buttons lead.** To your front end: `COMPANY.FRONT_END_HOST` plus the path of `EMAIL.LINKS` (defaults `/confirm/{token}`, `/reset-password/{token}`, `/confirm-email/{token}`, `/unsubscribe/{token}`, `/accept-invitation/{token}`). The front end page reads the token and calls the route of the server: `GET /confirmation_register/:token`, `POST /reset_password/:token`, `GET /me/email/confirm/:token` and the unsubscribe. Those confirmation routes answer JSON when the request has `Accept: application/json`; without it, they keep the answer of before (a page while `SERVER.IS_DEBUGGING`, JSON otherwise; `GET /verify_forgot_password/:token` redirects, or answers `{ reset_url }` for JSON). A project without a front end sets `EMAIL.LINKS.MODE: "backend"` and the links are the routes of the server, as in 2.0.

**The preview.** `npm run tenshi email preview -- --out=./.tenshi/email-preview` writes every email with sample data, in every language, light and dark (HTML and plain text), and an `index.html` that lists them, plus the billing notices (a plan active, changed, canceled, ended, a refund...) in the five languages. It needs no database and no network: open it to approve the look.

**Custom HTML templates.** A project can still keep its own HTML file in `tenshi/templates/` (the paths are `URL_FILES.TEMPLATES_PATH` and `URL_FILES.EMAIL_LANGUAGES_PATH`) and put its name (without `.html`) in `Notification.email_template`: `getEmailTemplate(name, language, variables)` (`tenshi/utils/htmlTemplateUtils.ts`) loads `emailMessages.<language>.json` (what is missing comes from the default language, else from English), fills the `{{ key }}` placeholders, the company placeholders (`companyName`, `companyLogo`, `companyDomain`, `year`) and your variables. A name that is an id of the catalog uses the design of the brand instead. To add a language, see [Languages](i18n.md#add-a-language).

**Notifications and preferences.** `sendEmailAndUserNotification` (`tenshi/builtin/notification/utils/NotificationUtils.ts`) is the function to call from your code:

1. it finds the template by code, in the version of the language of the receiver (see [below](#a-notification-in-several-languages));
2. it reads the **preferences** of the receiver (`notification_channels`, see [Platform](platform.md)): the channels `email` and `in_app` they allow for that code, with `"*"` for the others;
3. when the template has `required_send_email` and the user allows email, it renders that version in the language of the person ([how it is chosen](i18n.md#how-the-language-of-a-person-is-chosen)) and sends it;
4. when the user allows `in_app`, it stores the `user_notifications` row.

Important: `POST /usernotification/add` only **stores** the row; it does not send the email. The email goes out when your code (or a subscriber) calls `sendEmailAndUserNotification`.

**A notification between modules: the welcome message.** Nobody calls the notification module on registration. The auth module publishes `user.registered`, and `tenshi/builtin/notification/subscribers/WelcomeNotificationSubscriber.ts` reacts in `async` mode: the registration answers without waiting, and if the subscriber fails the registration is not affected. The migration `SeedWelcomeNotification` creates the template `WELCOME` (in-app only, no email, `is_system`) in every database, and `NotificationVersions` adds its versions in the other four languages when nobody edited it; edit its texts with `PUT /notification/edit`. If someone removes the row by hand, the subscriber does nothing.

**Routes and permissions**

| Route | Permission (role module) |
|---|---|
| `/notification/get`, `get_by_code`, `get_all`, `versions`, `add`, `edit`, `restore`, `delete`, `send_test` | `NOTIFICATION` (administrator) |
| `/usernotification/add` | `USER_NOTIFICATION` create (administrator) |
| `/usernotification/get`, `get_all`, `is_read`, `delete` | `USER_NOTIFICATION` (administrator and client; a client only reaches its own rows) |
| `POST /email/send_email`, `/email/send_email_all_users` | `SEND_MAIL` (administrator) |

### A notification in several languages

Write the notification in your main language; if you want, add other versions; each person receives theirs. Nothing is translated by itself: you write each version.

```bash
curl -X POST http://localhost:3000/notification/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "ORDER_SHIPPED", "language": "ja", "subject": "商品を発送しました", "email_message": "ご注文の商品を発送しました。" }'
```

The code already existed in English, so this adds its Japanese version. When your code sends `ORDER_SHIPPED`:

| The person reads | Gets |
|---|---|
| Japanese | the Japanese version |
| Portuguese (no version written) | the version of the default language (`SERVER.DEFAULT_LANGUAGE`) |
| Portuguese, and the notification only exists in Spanish | the Spanish one: better than nothing |

**Which one do I choose?** One version is enough when your people share a language. Add another when a real group of your users reads it; write first the ones that matter (a payment, a security notice).

- **What belongs to the notification and not to a version:** `type`, `required_send_email` and `email_template`. Changing one of them in a version changes it in all of them. The texts and the button (`action_url`, `action_text`) belong to each version.
- **The screen:** `GET /notification/versions?code=` lists every version, the oldest first; `GET /notification/get_by_code?code=&language=` gives exactly one; `PUT /notification/edit?id=` and `DELETE /notification/delete?id=` work on one version. Deleting the last version deletes the notification (it is only marked as deleted). Writing again a version that was deleted brings its row back.
- **Refusals:** the same code and language twice is a `409` with `data: { reason: "version_exists", field: "language" }`; a language that is not active is a `400` `invalid_language`.
- **Try one before anybody gets it:** `POST /notification/send_test { code, language }` sends you that version.
- What people already received does not change: each row of the bell keeps the texts it was sent with.

### Notifications for a front end

- **Types:** `type` must be one of `NOTIFICATIONS.TYPES` (default `GENERAL`, `SYSTEM`, `SECURITY`, `BILLING`); otherwise `400` with `data: { reason: "invalid_type", field: "type" }`.
- **Fixed code:** an edit with another `code` answers `400` `code_immutable`; the edit body of the contract has no `code`.
- **System notifications:** `is_system = 1` is read only. `WELCOME` keeps at least one version: deleting the last one answers `400` `system_notification`. A notice that Tenshi sends by itself is never deleted nor added: its text is edited and restored ([your own text](#the-system-notices-with-your-own-text)).
- **Only what can go out:** each version has `in_use`. `false`: the notice belongs to a module or an option that is off (credits, companies, the domain of a customer), so nobody can get it, and the web does not list it. Turn the module on and it comes back, with your text if you wrote one. A template of yours is always `true`.
- **What a screen asks of each version:** `customized` (`null`: a template; `false`: the text of Tenshi; `true`: yours), `editable` and `variables`.
- **The bell:** `GET /usernotification/mine` (only the caller's, newest first, paginated, with `notification_message`, `action_url`, `action_text`, `type` and `is_read`), `GET /usernotification/unread_count`, `PUT /usernotification/mark_read?id=` and `PUT /usernotification/read_all`. They ask only for a session, with no permission: everybody has a bell, whatever their role. Another user's id is a `404`.
- **Send me a test:** `POST /notification/send_test { code, language? }` (permission `NOTIFICATION` update, limit `NOTIFICATIONS.TEST_RATE_LIMIT`) sends it to the caller and answers `{ code, language, channels }`.
- **Lists for the screens:** `GET /app/capabilities` has `notifications { types, email_templates, languages }`.

### Documenting the fields of an entity

The OpenAPI document takes the `description`, the `example`, the `enum` and `readOnly` of each field from **one place per entity**: a `static apiDocs` on the class, next to its columns (see `tenshi/entity/Notification.ts`).

```ts
static readonly apiDocs: EntityApiDocs = {
  fields: {
    code: { description: "Unique code of the thing.", example: "WELCOME" },
    type: { description: "Its category.", example: "GENERAL", enum: () => config.NOTIFICATIONS.TYPES }, // a list or a function
  },
  editExcludes: ["code"],   // the edit body (<Entity>EditInput) does not carry them: the front end shows them read only
};
```

A field without docs gets the example the schema makes up. The examples of the bodies of the operations come from these same values. Run `npm run contract` after changing them.


### Which notices does your SaaS send?

This is the complete list, so you forget none before you open. Read it once with one question in mind: "when this happens to my customer, do they find out?".

How to read the tables:

- **In the app** is the bell of the front end. **Email** is an email to the person.
- **Who pays** means the active owners and admins of the company. When the plan belongs to a person (an application without companies), it is that person.
- **Your text**: **yes** = you rewrite it on the screen of the notifications ([below](#the-system-notices-with-your-own-text)). **In files** = you change the texts of `emailMessages.<language>.json`.
- **Setting** is the key that moves the notice or turns it off for everybody. "Always" means there is none.

**Account and security.** Only by email: the person may be outside the application, or somebody else may be inside.

| When | Who gets it | Email | In the app | Template | Setting | Your text |
|---|---|---|---|---|---|---|
| somebody signs up, or asks for the confirmation again | the person | yes | no | `registerEmail` | `AUTH.REQUIRE_EMAIL_CONFIRMATION` | in files |
| somebody signs up with an email that already has an account | the owner of the account | yes | no | `registerExistingEmail` | always | in files |
| the person asks for a link to open a locked account (`POST /auth/recover_user`) | the person | yes | no | `recoverUserByEmail` | always | in files |
| the account is ready | the person | only if the template asks for it | yes | `WELCOME` | `NOTIFICATIONS.WELCOME_ENABLED` | yes |
| the person confirms the email for the first time | the person | yes | no | `welcomeEmail` | `EMAIL.WELCOME_EMAIL` (off) | in files |
| an admin creates the account | the person | yes | no | `accountCreatedByAdminEmail` | always | in files |
| forgot password | the person | yes | no | `forgotPasswordEmail` | always | in files |
| the password changed: by the person, with the link of "forgot password" or by an admin | the person | yes | no | `passwordChangedEmail` | always | in files |
| the person asks to change the email | the new address (to confirm) and the old one (a warning) | yes | no | `emailChangeConfirmEmail`, `emailChangeRequestedEmail` | always | in files |
| the email changed: confirmed by the person, or changed by an admin | the **old** address | yes | no | `emailChangedEmail` | always | in files |
| 2FA turned on or off | the person | yes | no | `twoFactorEnabledEmail`, `twoFactorDisabledEmail` | always | in files |
| too many wrong passwords: the account is locked | the person | yes | no | `accountLockedEmail` | `SERVER.FAIL_LOGIN_MAX_NUMBER` | in files |
| a sign-in from a new device (never the first one) | the person | yes | no | `newDeviceLoginEmail` | `EMAIL.NEW_DEVICE_ALERT` (off) | in files |
| a login provider (Google, GitHub...) was linked to the account | the person | yes | no | `oauthLinkedEmail` | always | in files |
| the person deletes the account | the address it had | yes | no | `accountDeletedEmail` | always | in files |

**Companies and access.** Only with `TENANCY.MODE: "multi"`.

| When | Who gets it | Email | In the app | Code or template | Setting | Your text |
|---|---|---|---|---|---|---|
| an invitation is sent or sent again | the invited address | yes | no | `organizationInvitationEmail` | `send_email: false` in the request | in files |
| somebody was added without an invitation | that person | yes | yes | `ORGANIZATION_ACCESS_ADDED` | always | yes |
| somebody put their access on pause | that person | yes | yes | `ORGANIZATION_ACCESS_PAUSED` | always | yes |
| the access is back (a person gave it back, or the plan has room again) | that person | yes | yes | `ORGANIZATION_ACCESS_BACK` | always | yes |
| somebody took them out of the company | that person | yes | yes | `ORGANIZATION_ACCESS_REMOVED` | always | yes |
| the company has a new owner, or an agency handed over a workspace | the new owner | yes | yes | `ORGANIZATION_OWNER_NOW` | always | yes |
| the company was handed over to somebody else | the owner before | yes | yes | `ORGANIZATION_OWNER_BEFORE` | always | yes |
| the company will close, or the closing was canceled | all its active members | yes | yes | `ORGANIZATION_CLOSING_SCHEDULED`, `ORGANIZATION_CLOSING_CANCELED` | always | yes |
| the company closed | all its active members | yes | yes | `ORGANIZATION_CLOSED` | always | yes |
| the platform suspended the company (with the reason), or opened it again | its owners | yes | yes | `ORGANIZATION_SUSPENDED`, `ORGANIZATION_REACTIVATED` | always | yes |
| the custom domain stopped working, or works again | owners and admins (a client workspace without people of its own: the ones of its agency) | yes | yes | `CUSTOM_DOMAIN_FAILED`, `CUSTOM_DOMAIN_RECOVERED` | `TENANCY.CUSTOM_DOMAINS` | yes |
| the new plan has no room for everybody: some were paused | who pays | yes | yes | `PLAN_FIT_PAUSED` | always | yes |
| the same, for each person who was paused | that person | yes | yes | `PLAN_FIT_MEMBER_PAUSED` | always | yes |

**Plans and payments of the customer.** The days are counted before the date.

| When | Who gets it | Email | In the app | Code or template | Setting | Your text |
|---|---|---|---|---|---|---|
| the trial ends soon | who pays | yes | yes | `SUBSCRIPTION_TRIAL_ENDING` | `PLANS.TRIAL_NOTICE_DAYS` (3; `0` = off) | yes |
| a plan starts, changes, is canceled, is resumed or ends | who pays | yes | yes | `SUBSCRIPTION_ACTIVATED`, `SUBSCRIPTION_CHANGED`, `SUBSCRIPTION_CANCELED`, `SUBSCRIPTION_RESUMED`, `SUBSCRIPTION_ENDED` | `NOTIFICATIONS.BILLING_UPDATES_ENABLED` | yes |
| the customer pays by hand and the next payment is due | who pays | yes | yes | `SUBSCRIPTION_RENEWAL_DUE` | `PLANS.RENEWAL_NOTICE_DAYS` (7, and the last day; `0` = off) | yes |
| a plan of 6 months or more will be charged by itself | who pays | yes | yes | `SUBSCRIPTION_RENEWS_SOON` | `PLANS.AUTO_RENEWAL_NOTICE_DAYS` (15; `0` = off) | yes |
| a plan paid in advance ends and does not renew | who pays | yes | yes | `SUBSCRIPTION_ENDS_SOON` | `PLANS.EXPIRY_NOTICE_DAYS` (7; `0` = off) | yes |
| a charge failed (each try), or a period paid by hand ended without the payment | who pays | yes | yes | `SUBSCRIPTION_PAYMENT_FAILED` | `PLANS.RETRY_DAYS`, `PLANS.GRACE_DAYS` | yes |
| the main card failed and the backup one paid | who pays | yes | yes | `PAYMENT_METHOD_BACKUP_CHARGED` | always | yes |
| a payment succeeded | the payer and the billing email of the company, with the PDF | yes | no | `paymentReceiptEmail` | `PAYMENTS.RECEIPTS.EMAIL` | in files |
| a bank transfer was approved | the person who paid, and who pays | only when no receipt goes by email | yes | `TRANSFER_APPROVED` | always | yes |
| a bank transfer was rejected, with the reason | the person who paid, and who pays | yes | yes | `TRANSFER_REJECTED` | always | yes |
| money was given back | who pays | yes | yes | `PAYMENT_REFUNDED` | `NOTIFICATIONS.BILLING_UPDATES_ENABLED` | yes |

**AI credits.** More in [Credits](credits.md).

| When | Who gets it | Email | In the app | Code | Setting | Your text |
|---|---|---|---|---|---|---|
| the credits of the **company** ran out: once, until more come in. Without companies there is no notice: the person sees it on the screen | who pays (the person who was using them sees it on the screen) | yes | yes | `CREDITS_EXHAUSTED` | always | yes |
| most of the credits are used: once, until there are enough again | who pays | yes | yes | `CREDITS_LOW` | `CREDITS.LOW_NOTICE_PERCENT` (80; `0` = off) | yes |
| credits that were **bought** expire soon: once for each pack | who pays | yes | yes | `CREDITS_EXPIRING` | `CREDITS.EXPIRY_NOTICE_DAYS` (30; `0` = off) | yes |
| somebody reached the limit their company set | that person (the limit of the whole company: also who pays) | yes | yes | `CREDITS_CAP_REACHED` | `CREDITS.CAPS.ENABLED` | yes |
| the automatic purchase of credits failed | who turned it on, and who pays | yes | yes | `CREDITS_AUTO_PAY_FAILED` | `CREDITS.AUTO_TOP_UP.ENABLED`, `CREDITS.OVERAGE.ENABLED` | yes |

**You and the people of your platform.** Never a customer.

| When | Who gets it | Email | In the app | Code | Setting | Your text |
|---|---|---|---|---|---|---|
| a customer uploaded the receipt of a bank transfer (only the first one of each payment) | super admins, and the platform roles with `payment.update` | yes | yes | `TRANSFER_TO_REVIEW` | always | yes |
| a payment needs a person: a wrong amount, a refund the provider refused... | the same people | yes | yes | `PAYMENT_NEEDS_ATTENTION` | always | yes |
| a model of the AI was turned off because its price no longer leaves your margin | super admins | yes | yes | `AI_MODEL_BLOCKED` | `AI.MARGIN.MIN_PERCENT` | yes |
| the AI provider refuses you: the key is wrong, or your account there has no balance | super admins, once a day | yes | yes | `AI_PROVIDER_REFUSED` | always | yes |

**Scheduled tasks and AI.** More in [Schedules](schedules.md).

| When | Who gets it | Email | In the app | Code | Setting | Your text |
|---|---|---|---|---|---|---|
| a scheduled task finished, waits for an approval or failed | the person who made it | only if they asked for it in that task | yes | `SCHEDULE_DONE`, `SCHEDULE_WAITING`, `SCHEDULE_FAILED` | the person, in each task | yes |
| somebody shared a conversation of the AI with them | each person added by name; nobody when it is for the whole company | yes | yes | `AI_CONVERSATION_SHARED` | the person, in their notices | yes |
| a scheduled task was turned off after failing several times in a row | the person who made it | only if they asked for it | yes | `SCHEDULE_OFF` | `SCHEDULES.MAX_FAILURES` (3) | yes |

**Emails you send yourself** are not in the tables: `newsEmail` (your news, the only kind with an unsubscribe link), `notificationEmail` (a message from your screen or your code), and two that wait for code of yours: `recoveryCodesRegeneratedEmail` and `dataExportReadyEmail`.

**Can a person turn one off?** Yes, by **topic** and channel. `GET /me/notices` answers the topics that may reach that person, with their names in their language, and `PUT /me/notices` with `{ "topics": { "payments": { "email": false } } }` stops the emails about payments. `fixed: true` is a channel nobody can turn off: everything about money, access or the platform always stays in the bell.

| Topic | What it has | Fixed |
|---|---|---|
| `security` | the emails of account and security | email |
| `payments`, `plan` | who pays: charges, transfers, refunds; the life of the plan | the bell |
| `credits` | the AI credits that run out, expire or reach a limit | the bell |
| `companies` | access given, paused or taken away; a company that closes or changes hands; its domain | the bell |
| `schedules` | the scheduled tasks of the person | nothing |
| `platform_payments`, `platform_ai` | the people of the platform: a receipt to review, a model that was turned off | the bell |
| `leads` | the people of the platform: somebody asked for a demo or joined the waiting list (with the module [`leads`](leads.md)) | nothing |
| `messages` | `WELCOME`, your own notifications and every code without a topic | nothing |

A code can still be set apart with `PUT /me/preferences`: `{ "notification_channels": { "SUBSCRIPTION_CHANGED": [] } }` stops the email of that one only. The order is the code, its topic (`"topic.plan"`) and `"*"`, "all the others". **Your own topic**, so the notices of your module do not hide among the messages: `declareNoticeTopic({ key: "orders", codes: ["ORDER_SHIPPED"], channels: ["email", "in_app"], fixed: [], audience: "everyone", texts: { en: { name: "Orders", description: "When an order ships." } } })` (`tenshi/preferences/NoticeTopics.ts`), when the module loads.

Nobody can turn off the emails of **account and security**, the invitation, the receipt and `ORGANIZATION_OWNER_BEFORE` (your company was handed over). A notice of yours can do the same with `always: true`. The reason: if somebody gets into an account, the first thing they do is silence the warnings. It is what banks and the big services do. The only thing that stops them is an address that bounced, because writing to it again hurts the reputation of your domain.

**What is not announced, and why.** A notice nobody needs teaches people to ignore the one that matters.

| What | Where it is seen instead |
|---|---|
| the result of something the person just did (bought credits, changed a name, left a company) | on the screen, at that moment |
| a monthly plan that renewed | the receipt of the payment already says it |
| the credits of the plan that renew each month | on the usage screen; only the bought ones are announced before they expire |
| a background job that failed for good | `GET /jobs?status=dead` and the log ([Queue and jobs](queue-and-jobs.md)) |
| a dispute (a customer asked the bank for the money back) | the dashboard and the emails of your payment provider: keep those turned on |

**Left for later**, so you know it today: a saved card that is about to expire (the payment methods already answer `expires_soon`), the sign-in from a new device turned on by default, a [webhook](webhooks.md) that keeps failing (its deliveries are in `GET /webhooks/endpoints/:id/deliveries`), a visit of support to a company (its owner sees it in `GET /organization/support_visits`), the credits at 80 %, and a role changed inside a company.

**How do I add my own notice?** In three steps, for example "your order was shipped":

1. Publish an event in your module when it happens, and subscribe to it ([Events and the queue](../ARCHITECTURE.md#6-events-and-the-queue)).
2. In the subscriber, build the `SystemNotice` and call `noticeUsers(userIds, notice)` ([System notices](#31-system-notices)).
3. Call `declareSystemNotice("ORDER_SHIPPED", ...)` when the module loads, so the owner can rewrite its text (the example is in [the next part](#the-system-notices-with-your-own-text)).

Before you add it, ask the three questions of this list: does the person have to do something, or lose something if they do not know? Are they outside the application when it happens? Does another notice already say it? "Yes, yes, no" is a good notice.

### 3.1 System notices

A module that has to tell people something calls `noticeUsers(userIds, notice)` (`tenshi/builtin/notification/utils/SystemNotice.ts`). A `SystemNotice` has a `code`, a `type` and the texts in the five languages, built with `inEveryLanguage(language => ...)` from `tenshi/data/json/i18n/notices.<language>.json` ([Languages](i18n.md)). There is one row of `notifications` per notice and active language, created at every start (`is_system = 1`, so nobody deletes it), and the owner of the SaaS can rewrite it ([below](#the-system-notices-with-your-own-text)). Each person gets the notice in their language, only on the channels they did not turn off (`in_app`, `email`), and the email uses `notificationEmail`. `email: false` keeps one notice only in the application, and `attachments` sends files with its email (the [schedules](schedules.md) use both). It never throws: a notice that fails is logged and the work that caused it goes on. Every code, who gets it and the setting that moves it are in [the list above](#which-notices-does-your-saas-send); the billing ones are explained in [billing 3.11](billing.md#311-complimentary-plans-and-the-billing-emails). The subscribers live in `tenshi/builtin/notification/subscribers/`.

### The system notices with your own text

Tenshi writes "Your Pro plan is active". You want "Welcome aboard! Pro is yours". Open the notification, change the text, save. From then on that is what people get, with their data in place. It is what Shopify does with its order notifications: a good text from the first day, yours when you want it.

```bash
curl -X PUT "http://localhost:3000/notification/edit?id=31" ... \
  -d '{ "subject": "Welcome aboard! {plan} is yours", "email_message": "Thank you for trusting us. {details}" }'
```

A customer (English, plan Pro) gets: *"Welcome aboard! Pro is yours"* and *"Thank you for trusting us. Your Pro plan is active from today. Your next payment, $7.00, is on January 10, 2027. You can see or change your plan on your billing page."* A customer who reads Japanese keeps the Japanese text of Tenshi: you changed only the English one.

**The variables.** `{plan}` is replaced by the plan of each person, in their language. Every version answers the ones it may have, with an example, so the editor can show them as buttons:

```json
{ "code": "SUBSCRIPTION_ACTIVATED", "language": "en", "customized": false, "editable": true,
  "subject": "{title}", "email_message": "{details}", "notification_message": "{short}",
  "variables": [
    { "name": "plan", "example": "Pro" },
    { "name": "title", "example": "Your Pro plan is active" },
    { "name": "details", "example": "Your Pro plan is active from today. Your next payment, ..." },
    { "name": "short", "example": "Your Pro plan is active. Next payment: ..." } ] }
```

`{title}`, `{details}` and `{short}` are in every notice: they are **the whole text of Tenshi for what happened**. A change of plan may be an upgrade today or a downgrade at the end of the month; with `{details}` your text stays true in both. That is why some notices start as `{title}` and `{details}`: write around them.

| What you do | What happens |
|---|---|
| Nothing | People get the text of Tenshi. A better text of a new version arrives by itself |
| Save the form without a change | Nothing: it is still the text of Tenshi |
| Change the subject, the message or the short text | `customized: true`: yours goes out in that language, and no new version of Tenshi touches it |
| Write a variable that the notice does not have | `400` per field, with the valid ones (`unknown_variable`, `allowed`) |
| Change the type, the button or the template | `400` `not_editable`: the code decides them, so a change would do nothing |
| `POST /notification/restore?id=` | Back to the text of Tenshi in that language |
| `POST /notification/send_test { code, language }` | The notice with sample data, with the text of today, to you |
| Delete it | `400` `system_notification`: restore it instead. To stop the billing ones, `NOTIFICATIONS.BILLING_UPDATES_ENABLED`; each person also turns off what they do not want |

**Which one do I choose: `{details}` or my own words?** Keep `{details}` when the notice talks about money or dates: Tenshi already says the right amount and day in each case. Write everything yourself when the notice always says the same, for example "your domain works again".

**A notice of your own module.** `noticeUsers` sends it as your code wrote it. To let the owner rewrite it too, declare it once with sample data, when the module loads:

```ts
import { declareSystemNotice } from "@TenshiJS/builtin/notification/utils/NoticeTexts";

declareSystemNotice("ORDER_SHIPPED", () => orderShippedNotice({ order: "1042", date: new Date("2027-01-10") }));
```

Its variables are the ones of `NoticeText.variables` (`variables: { order }`). Without this line the API answers `editable: false` and refuses the edit: a screen never lets somebody change a text that nobody would read. `WELCOME` is not a system notice: it is a template of the list above, and it always went out with the text of its row.

| File | What to look at |
|---|---|
| `test/unit/SystemNoticeTexts.test.ts` | the variables of every notice, the same in the five languages; which text goes out |
| `test/e2e/SystemNoticeTexts.e2e.test.ts` | edited in Spanish and not in Japanese, a wrong variable, the test, the restore, and a start that never writes over your text |

**The button of a system notice.** The button of the email is also in the bell: `action_url` and `action_text` of `GET /usernotification/mine`. When the page is one of your front end, `action_url` is only its path (`/billing`, `/billing/plans`, `/credits`, `/account/companies`, `/org/brand`, `/platform/payments/{id}`), so the person stays on the domain they are in. A person can be in several companies, so the button of a notice about one of them (its plan, its payments, its credits, its domain) goes through `/open?company=<id>&to=/billing`: the front end changes to that company first and then opens the page. Without it, the owner of two companies would open the plan of the wrong one. The button is kept in the `payload` of each notification, in the language of the person; the one of a template (a notification you wrote) wins over it.

The invitation routes **do send the email** now (`organizationInvitationEmail`): `POST /organization_invitation/add` and `.../:id/resend` take `send_email` (default `true`; `false` only returns the link).

**The sender name of a company.** With `TENANCY.ORG_BRANDING` on, the invitation email names the company with its display name, and when the company has the `white_label` level the email also comes from that name: `sendAccountEmail` and `sendTemplatedEmail` take an optional `fromName`, which goes through the same cleaning as any sender name (line breaks, quotes and angle brackets removed). The **address** never changes: it is the one of `EMAIL.EMAIL_FROM`, because sending from an address the app does not control fails SPF and DKIM. Only invitations use it; receipts, security emails and platform notices keep the platform's name. See [Multi-tenant 3.6](multi-tenant.md#36-branding-and-white-label).

### 3.2 The Email screen and the announcements

The super admin has an **Email** screen in the web. Everything it uses needs `send_mail.create`, a permission of the platform: the owner or the admin of a company never has it, so they never see whether the email of the platform works, nor its announcements.

| Route | What it does |
|---|---|
| `GET /email/settings` | Whether email works, in words: `state` is `connected` (a provider with its settings), `not_configured` (the provider lacks a host or a key: nothing goes out), `log` (nothing goes out on purpose) or `outbox` (saved in a folder, development only). It also says the sender, whether emails go through the queue, whether bounces are tracked, what this process sent and failed since it started, how many people get the news today (`people.subscribed`) and how many addresses do not (unsubscribed, bounced, complained). `newsletter` and `announcement_consent` say whether only who said yes gets them. Never a secret. |
| `POST /email/test` | Sends a test email **now** (not through the queue) to the address of who asks, in their language. `sent: false` means the provider refused it; the log of the server says why. |
| `GET /email/announcements` | The announcements sent, the newest first: subject, languages, audience, state (`queued`, `sending`, `sent`, `failed`), how many people and how many got it. |
| `GET /email/announcements/audiences` | What an announcement can go to: `everyone`, `plans` (with the module billing) and `companies` (with companies). It lists the plans with their names and finds companies by name (`?company=`). |
| `POST /email/announcements/preview` | Changes nothing. Says how many people get it, how many are left out and why, how many get each language, and the email of each language exactly as it will look. |
| `POST /email/announcements/send` | Saves it and hands it to the queue (job `email.announcement`, queue `email`; at once when the module queue is off). Audited as `email.announcement_sent`. `409 { reason: "no_recipients" }` when nobody would get it. |

**An example.** A project management SaaS ships a new report. The super admin writes "What is new this month" in English and "Novedades del mes" in Spanish, chooses the people of the plan Pro, and sees in the preview: 135 people in the plan, 120 get it (80 in English, 40 in Spanish), 15 left out because they unsubscribed from the news. They send it; the list says "Sending", then "Sent: 120 of 120".

**Who gets an announcement.** An announcement is **news**, never a transactional email, so it follows the rules of [Delivery state, news and unsubscribe](#delivery-state-news-and-unsubscribe):

- only active accounts with a confirmed email;
- never who unsubscribed from the news, nor an address that bounced or complained (`users.email_status` must be `ok`);
- with [the newsletter](#33-the-newsletter-news-only-for-who-says-yes) on, only who said yes and did not take it back (table `consents`). Off (the default): everybody who did not unsubscribe. `EMAIL.ANNOUNCEMENT_CONSENT` names another consent of your own; set alone, it asks nobody;
- each person reads it in their language; when that language has no text, in the default language; else in the first one written;
- every email carries the one-click unsubscribe link.

The audience is read again when the job runs: who unsubscribed after the preview is left out. The job sends in batches of 200 people ordered by id and saves where it got to after each batch, so a retry of the queue continues there and nobody gets it twice. The job carries only the id of the announcement; the texts stay in the table `email_announcements`.

**Is this how real SaaS do it?** Yes, in a small way: Intercom, Mailchimp and Customer.io all separate the "product updates" from the transactional emails, show the size of the audience before sending and respect the unsubscribe. Tenshi does not try to be a marketing tool: no campaigns, no A/B tests, no opens. For that, connect one of those tools.

### 3.3 The newsletter: news only for who says yes

One setting turns it all on:

```bash
npm run tenshi config set -- EMAIL.NEWSLETTER.ENABLED=true
```

| | Off (the default) | On |
|---|---|---|
| The sign-up | Asks nothing | The box "I want to get news and offers by email", apart from the terms, never ticked and never obligatory |
| Who came in with Google, or had an account from before | Gets the news until they unsubscribe | Is asked **once** in the web, and gets nothing until they say yes |
| Who gets an announcement | Everybody who did not unsubscribe | Only who said yes |
| The proof of the yes | None | A row of `consents` (`marketing`) with the version of the sentence, the date and the IP |

**Which one do I choose?** On, if you have customers in the European Union, the United Kingdom, Brazil or Canada, or you do not know where they will come from: the law there asks for an explicit yes before a commercial email, and a box that is already ticked does not count. Off, for an internal tool, or when you only write about the service itself. An explicit yes with its proof is **industry standard**: Stripe, Shopify and Mailchimp keep the same three things. This is not legal advice.

**An example.** A bakery course SaaS turns it on with 400 accounts. That day nobody is subscribed. A new student ticks the box; a teacher with an account from before sees one line, "Do you want to get our news and offers by email?", and says yes; another one says no and is never asked again. Before writing, the super admin reads in the Email screen "152 people get your announcements today", and the announcement goes to those 152.

**One state, four places.** The box of the sign-up, the switch "News" of Preferences, the consent in Privacy and the button of each email change the same thing, in one transaction (`changeNews` of `tenshi/services/EmailServices/Newsletter.ts`): the consent and `users.email_status`. So no screen says yes while another says no. A person gets the news when **both** say yes: a consent that was not taken back, and an address that is `ok`.

| A front end asks | Where |
|---|---|
| Do I show the box? | `newsletter` of `GET /app/capabilities` |
| The answer of the box | `news_emails: true` or `false` in `POST /auth/register`. Without the field the account counts as not asked. Another value: `400` with `data: { "field": "news_emails" }`, and nothing is created |
| Do I ask this person? | `newsletter` of `GET /me/context`: `{ subscribed, answered }`. Ask when `answered` is `false`. `null` when the newsletter is off, and for the super admin |
| The answer, now or later | `PUT /me/profile { "news_emails": true }` |
| How many are subscribed | `people.subscribed` of `GET /email/settings` |

**Things to know:**

- **The server puts the version**, never the browser: the one of `EMAIL.NEWSLETTER.CONSENT_VERSION`. Change it when you change the sentence. Who said yes to the old sentence stays subscribed, with the version they accepted.
- **Marking an email as spam takes the yes back**, and that address cannot be subscribed again.
- A `news` email that your code sends goes through the same check: `EmailService` holds it back when the account did not say yes, and the log says `without consent`.
- **Turning it off later** deletes nothing: who unsubscribed stays out, and everybody else gets the news again, also who never answered. Think about it twice.
- Transactional emails (a password, a receipt, a notice) never depend on this.

## 4. Why it was built this way

- **Decision:** the email provider is an interface plus a factory, and a provider with missing settings degrades to `log`. See [ADR 0008](../adr/0008-modules-as-single-source-of-truth.md): each module declares its routes and permissions in one place (`defineModule`), and the email provider follows the same Adapter + Factory shape as the database adapters.
- **Discarded alternative:** one hard-wired SMTP client. It is shorter, but every provider with an HTTP API (Resend, Brevo) would need changes in the callers, and tests would have to mock the network.
- **Accepted costs:** `sendEmail` answers `false` instead of throwing, so a caller that ignores the result silently loses an email unless it uses the queue; and the templates are simple string replacement, not a full template engine. Small and predictable was preferred. Also, the welcome subscriber runs in the background: a crash between the registration and the subscriber can lose the welcome message.
- **The queue is opt-in** because it needs the queue module and a worker; a small app can start with direct sending.
- **Notification channels belong to the user**, in `preferences`, so the sender does not decide against their choice.

## 5. What it protects

- **Header injection:** the sender name is cleaned of line breaks, quotes and angle brackets, and `replyTo` must be one plain address.
- **Secrets:** API keys come from the environment; the log transporter never writes the body (it holds activation and reset links); the logs name the missing key, not its value; the Brevo key is only in a header.
- **Surprise sends:** a development setup cannot send real emails by mistake.
- **Lost emails:** the queue retries with backoff.
- **User choice:** channels per notification kind, and the language of the user.
- **A user's data:** `user_notifications` answers carry ids only, a client only reaches its own rows, and the rows are in the privacy export and are erased with the account ([Privacy](privacy.md)).
- **Left to you:** the variables are put into the HTML as they are (no escaping), so do not pass untrusted text as a variable, and keep the HTML of `body_message` for administrators only. Do not put secrets or long-lived links in the text of a template.

## 6. Study the tests

| File | Look for |
|---|---|
| `test/unit/EmailTransporters.test.ts` | `describe('transporter factory')`: `never sends by surprise: a provider without settings becomes the log transporter`; `warns once, when it is created (at startup)...`; `the email service never throws and can use the application transporter`. Also `builds a From that cannot inject headers` and one `describe` per provider (SMTP, Resend, Brevo) that checks the request and the `false` answer on an error or a timeout. |
| `test/e2e/EmailProviders.e2e.test.ts` | `register: the confirmation email goes through the provider, in the language of the user (es)`; `forgot password: the reset email goes through the provider (en by default)`. |
| `test/e2e/Languages.e2e.test.ts` | `describe('a notification template with versions')`: one version per language, who gets which, edit, test and delete. |
| `test/unit/NotificationUtils.test.ts` | `respects the channels the user chose for each kind of notification (and "*" for the others)`; `uses the language of the preferences over the one of the account`; `does not send anything when the user does not exist or the notification has no email`. |
| `test/e2e/ModulesReview.e2e.test.ts` | `email: send_email and send_email_all_users (filters by real columns, only active users); a CUSTOMER gets 403`; `notification: the admin manages them (an edit keeps the fields not sent); a CUSTOMER gets 403`. |
| `test/e2e/ImportantNotices.e2e.test.ts` | the password changed with the link or by an admin, a plan that ends or renews, credits that expire, a payment that needs a person and an AI provider that refuses: each one told once, in the app and by email. |
| `test/e2e/ImportantNoticesMulti.e2e.test.ts` | with companies: each change of the access of a member, told only to them; credits that ran out, told to who pays; a new owner and the one before; who leaves alone gets nothing. |
| `test/unit/ImportantNotices.test.ts` | the texts of these notices and their buttons, in the five languages. |
| `test/e2e/AuditPrivacy.e2e.test.ts` | `user.registered: the notification module sends the welcome notification by itself (async subscriber)`. |
| `test/e2e/EmailOperations.e2e.test.ts` | `a client reads none of the screens of the platform`; `the super admin sees whether email works, in words and numbers, never a secret`; `the test email goes to the address of who asks, now`; `the preview counts who gets an announcement, leaves out who unsubscribed and shows each language`; `with EMAIL.ANNOUNCEMENT_CONSENT only who gave that consent counts`. |
| `test/e2e/EmailOperationsMulti.e2e.test.ts` | `REQUIRED: the owner of a company reads nothing of the platform, nor of another company`; `an announcement to company A reaches its people in their language through the queue, never company B`. |
| `test/unit/EmailOperations.test.ts` | `announcements: what a body may say` (the texts, the audience, the language of each person). |
| `test/e2e/Newsletter.e2e.test.ts` | `the box left alone subscribes nobody, and nobody asks again`; `the switch, the page of privacy and the link of an email leave the same state`; `an announcement goes only to who said yes, and the Email screen says how many they are`; `with the setting off everything is as before: no question, and the news go to who did not unsubscribe`. |
| `test/unit/NewsConsent.test.ts` | `says what makes it impossible: a consent that does not exist, one that is obligatory, no version`. |
| `test/unit/NoticesInUse.test.ts` | `without companies, credits nor domains, their notices are out; the ones of the plan and of the project stay`. |

## 7. For interviews

**Q:** How do you make email sending independent from the provider?
**A:** An interface (`IEmailTransporter`) with one class per provider and a factory that reads `EMAIL.PROVIDER`: the Adapter and Factory patterns. Callers only know `EmailService.sendEmail`. Changing from SMTP to Resend is a configuration change, even at runtime with the hot reload.

**Q:** Why should sending an email not be done inside a database transaction?
**A:** An email cannot be rolled back, and a transaction can be retried after a deadlock, so the email could be sent twice or for data that never committed. Send after the commit, with a subscriber to an event or with the queue.

**Q:** What does the queue add to email sending?
**A:** Durability and retries. The email is a job row written to the database, a worker sends it, and a failing provider is retried with backoff. Without it a provider outage loses emails.

**Q:** What happens if the email settings are missing in development?
**A:** The factory builds the `log` transporter and warns once with the missing key name. The app still starts, and nothing is sent. A hard failure would block developers; a silent real send would be worse.

**Q:** How would you protect against email header injection?
**A:** Never put user input in headers as it is. Tenshi removes line breaks, quotes and angle brackets from the sender name, and accepts only one plain address for `replyTo`.

## 8. Try it yourself

Run the tests of the factory and of the notification channels (no database needed):

```bash
npx jest test/unit/EmailTransporters.test.ts test/unit/NotificationUtils.test.ts --coverage=false
```

Observe the test `never sends by surprise`: it shows that a provider without a key becomes the `log` transporter. Then set `EMAIL.PROVIDER` to `resend` in a copy of your config without a key, start the app, and read the warning (it names `EMAIL.RESEND_API_KEY` and never a value).

---
**Previous:** [Privacy: export and delete](privacy.md) · **Next:** [Languages (i18n)](i18n.md) · **Index:** [Documentation index](../README.md)
