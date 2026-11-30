# Notifications and email

> **Modules covered:** `notification`, `email`
> **Level:** intermediate  ·  **Reading time:** 11 min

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
| `code` | The unique name of the template. Other code finds it by this. |
| `subject`, `email_message` | The texts of the email. `notification_message` and `another_message` are for the in-app notification. |
| `required_send_email` | `1`: this kind of notification is also sent by email. |
| `email_template` | The HTML template to use; `null` means the generic one. |
| `language` | Defaults to `SERVER.DEFAULT_LANGUAGE`. |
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

Other keys: `EMAIL_FROM` (default `no-reply@example.com`; it may be `Name <address>`) and `USE_QUEUE` (default `false`). Secrets come from the environment (`TENSHI_EMAIL_AUTH_USER`, `TENSHI_EMAIL_AUTH_PASSWORD`, `TENSHI_EMAIL_RESEND_API_KEY`, `TENSHI_EMAIL_BREVO_API_KEY`, `TENSHI_EMAIL_FROM`), never from the config file in the repository.

**A provider without its settings becomes `log`**, with a warning once at startup that names the missing key (never its value). Nothing is sent by surprise, and the app never crashes because of the email configuration. An unknown provider name does throw.

**Sending.** `EmailService.sendEmail(options)` never throws: a failure is logged and the method answers `false`. Every email is **multipart** (HTML and a plain-text version made from the HTML by `PlainText.ts`). The `From` header is built so a name cannot inject another header (`buildFromHeader`).

**The queue option.** With `EMAIL.USE_QUEUE=true` the email becomes a job `email.send` of the durable queue (see [Queue and jobs](queue-and-jobs.md)) and `sendEmail` answers `true` once the job is written. The worker sends it and retries with backoff when the provider fails, so a provider that is down for a while loses no email. If the job cannot be written (for example the queue module is not installed), the method answers `false`.

**Changing the provider without a restart.** A reload of the configuration (see [Platform](platform.md)) builds the transporter again (`EmailService.refreshFromConfig`), unless the application set its own with `EmailService.useTransporter(...)`.

**Templates.** HTML files in `tenshi/templates/` (`genericTemplateEmail.html`, `registerEmail.html`, `forgotPasswordEmail.html`, ...). The paths are `URL_FILES.TEMPLATES_PATH` and `URL_FILES.EMAIL_LANGUAGES_PATH`. `getEmailTemplate(name, language, variables)` (`tenshi/utils/htmlTemplateUtils.ts`):

1. loads `emailMessages.<language>.json` (falls back to `en`) and fills the `{{ key }}` placeholders with those texts;
2. fills the company placeholders (`companyName`, `companyLogo`, `companyDomain`, `year`) from `COMPANY.*`;
3. fills your variables (`userName`, `emailSubject`, `emailContent`...).

To add a language, add `emailMessages.<code>.json`. To add a template, add the HTML file and put its name (without `.html`) in `Notification.email_template`.

**Notifications and preferences.** `sendEmailAndUserNotification` (`tenshi/builtin/notification/utils/NotificationUtils.ts`) is the function to call from your code:

1. it finds the template by code;
2. it reads the **preferences** of the receiver (`notification_channels`, see [Platform](platform.md)): the channels `email` and `in_app` they allow for that code, with `"*"` for the others;
3. when the template has `required_send_email` and the user allows email, it renders the template in the language of the user's preferences and sends it;
4. when the user allows `in_app`, it stores the `user_notifications` row.

Important: `POST /usernotification/add` only **stores** the row; it does not send the email. The email goes out when your code (or a subscriber) calls `sendEmailAndUserNotification`.

**A notification between modules: the welcome message.** Nobody calls the notification module on registration. The auth module publishes `user.registered`, and `tenshi/builtin/notification/subscribers/WelcomeNotificationSubscriber.ts` reacts in `async` mode: the registration answers without waiting, and if the subscriber fails the registration is not affected. To turn it on, create a template with the code `WELCOME`. Without it, the subscriber does nothing.

**Routes and permissions**

| Route | Permission (role module) |
|---|---|
| `/notification/get`, `get_by_code`, `get_all`, `add`, `edit`, `delete` | `NOTIFICATION` (administrator) |
| `/usernotification/add` | `USER_NOTIFICATION` create (administrator) |
| `/usernotification/get`, `get_all`, `is_read`, `delete` | `USER_NOTIFICATION` (administrator and client; a client only reaches its own rows) |
| `POST /email/send_email`, `/email/send_email_all_users` | `SEND_MAIL` (administrator) |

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
| `test/unit/NotificationUtils.test.ts` | `respects the channels the user chose for each kind of notification (and "*" for the others)`; `uses the language of the preferences over the one of the account`; `does not send anything when the user does not exist or the notification has no email`. |
| `test/e2e/ModulesReview.e2e.test.ts` | `email: send_email and send_email_all_users (filters by real columns, only active users); a CUSTOMER gets 403`; `notification: the admin manages them (an edit keeps the fields not sent); a CUSTOMER gets 403`. |
| `test/e2e/AuditPrivacy.e2e.test.ts` | `user.registered: the notification module sends the welcome notification by itself (async subscriber)`. |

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
**Previous:** [Privacy: export and delete](privacy.md) · **Next:** [Platform: config, flags, UDC, health, preferences](platform.md) · **Index:** [Documentation index](../README.md)
