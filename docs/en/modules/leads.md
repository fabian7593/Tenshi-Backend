# The contacts of the landing page

> **Modules covered:** `leads`
> **Level:** beginner  ·  **Reading time:** 6 min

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

Not every SaaS is sold with a sign-up button. Some are shown first by a person, and some do not exist yet and want to know who is waiting. Both need the same small thing: a form on the landing page that asks for an email, and a place where the team reads it.

| The landing page says | The person leaves | `kind` |
|---|---|---|
| "Ask for a demo" | Their email, and if they want their name, company and a message | `demo` |
| "Tell me when it opens" | Their email | `waitlist` |

**Do I need it?** If people create their account by themselves, no: leave it off. Turn it on when the landing page is of the kind *demo* or *waiting list*.

The contacts belong to **the platform** (who runs the SaaS), never to a company. A contact is not a user: it has no password and cannot sign in. It is off by default. `npm run tenshi module enable leads` turns it on, or by hand:

```json
{ "MODULES": { "leads": true } }
```

The first time, make its table and start the backend again: `npm run tenshi migrate run`.

The web reads `leads` in `GET /app/capabilities` and only then shows the form and the screen Platform › Contacts.

## 2. A small, complete example

**Step 1, somebody fills the form.** There is no account: only the API key, which the server of the front end has.

```bash
curl -X POST http://localhost:3000/leads \
  -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "kind": "demo", "email": "maria@example.com", "name": "Maria Rojas", "company": "Corner Bakery", "message": "Can we see it on Thursday?", "language": "en" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "received": true },
  "info": "Insert Entry Successful"
}
```

**Step 2, the team is told.** The super admins get a notice in the bell and by email: *Somebody asked for a demo*, with a button to the contacts.

**Step 3, the team reads it and follows it.**

```bash
curl "http://localhost:3000/leads/get_all?status=new&q=bakery" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```bash
curl -X PUT "http://localhost:3000/leads/edit?id=14" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "status": "contacted", "notes": "Demo on Thursday at 10" }'
```

| `status` | Means |
|---|---|
| `new` | Nobody has written to them yet |
| `contacted` | Somebody did |
| `won` | They bought |
| `lost` | They will not |

What the person wrote never changes. `DELETE /leads/delete?id=` removes the row for good: use it when somebody asks you to forget them.

## 3. How it works inside

- **The form** is `POST /leads`: `LeadValidations` reads it (every wrong field at once), `LeadService.receive` keeps it.
- **An email that is already waiting adds nothing**: one row in the waiting list, and three requests of a demo that nobody answered yet. The answer is the same.
- **The notices** go to the people of the platform who may read the contacts (`lead.get_all`): `LEAD_DEMO` for every demo, and `LEAD_WAITLIST` once a day at most, because a waiting list may grow by thousands. Their texts are edited like any other, and each person may turn them off (topic *Contacts of the landing page*).
- **The event `lead.created`** (`leadId`, `kind`) is for your code: send the contact to your CRM from a subscriber.
- **The permissions** are `lead.get_all`, `lead.update` and `lead.delete`, of the platform. The super admin has them; give them to a role of sales if you have one.
- **The daily job `tenshi:purge-leads`** deletes the contacts older than `LEADS.KEEP_DAYS` (a year).

Settings: [CONFIGURATION, LEADS](../CONFIGURATION.md#leads).

## 4. Why it was built this way

- **It is not the table of users.** Somebody who asks for a demo did not accept your terms nor choose a password. Mixing them would count people who do not exist in every report.
- **The answer never changes.** "This email is already in the list" tells a stranger who is interested in your product.
- **There is no CRM here.** Four statuses and a note are enough to not lose anybody. When a team needs more, the event takes the contact to the tool they already use.
- **It has an end date.** It is the data of people who are not your customers; keeping it forever is a risk with no benefit.

## 5. What it protects

| Risk | What stops it |
|---|---|
| Robots | A field people do not see (`website`): with something in it, nothing is kept and the answer is the same. And a limit per visitor, `LEADS.RATE_LIMIT` (5 every 10 minutes) |
| Finding out who asked | The same answer always |
| Personal data in emails and logs | The notice, the event and the audit never carry the email, the message nor the notes: the audit says which fields changed |
| Somebody of a company reading them | They are of the platform: a customer gets `403`, and so does the owner of a company |
| The right to be forgotten | Deleting removes the row; and if that person opened an account, what they left here goes with their [export and their deletion](privacy.md) |

## 6. Study the tests

| Test | What it proves |
|---|---|
| `test/unit/Leads.test.ts` | What the form accepts, the settings and the texts of the notices in every language |
| `test/e2e/Leads.e2e.test.ts` | The whole trip against the database: the visitor, the notice, the team, a customer who may not, the deletion |

## 7. For interviews

- *Why does the form answer 200 to a robot?* An error would tell it which field gave it away. It believes it worked and leaves.
- *Why does a waiting list not send one email per person?* The day it goes well would be the day the team stops reading the notices.
- *Why is the API key enough?* The browser never has it: the server of the front end sends the form, so the limit and the hidden field are checked before anything reaches the API.

## 8. Try it yourself

1. Set `MODULES.leads` to `true`, run `npm run tenshi migrate run` and start the backend again.
2. Send the form of step 1 twice with `"kind": "waitlist"`, and look at how many rows there are.
3. Write a subscriber of `lead.created` that writes a line in the log, and send a third one.

---

**Previous:** [The chat for the customers of your customer](customer-chat.md) · **Next:** [Webhooks](webhooks.md) · **Index:** [Documentation index](../README.md)
