# The chat for the customers of your customer

> **Modules covered:** `customer_chat`
> **Level:** intermediate  ·  **Reading time:** 12 min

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

Your SaaS has customers: companies. Those companies have customers of their own: the people who visit their website. The module `customer_chat` gives each company **a chat for its visitors**, answered by the AI **only from the files of the company**. We call those visitors **the customer of your customer**.

An example. Your SaaS is a platform for restaurants. A restaurant uploads its menu and its hours, turns the chat on and pastes one line on its website. A visitor asks "do you have gluten-free dishes?" and the chat answers from the menu. The restaurant pays with its credits. It is what Intercom Fin, Zendesk AI or Tidio sell, inside your SaaS.

| Who | What they do here | Example (a SaaS for restaurants) |
|---|---|---|
| **You, the super admin** | Turn the module on for the project, decide which plans include it and how many conversations a month | The "Pro" plan includes the chat with 1,000 conversations a month |
| **The owner (or an admin) of a company** | Turns it on for the company, writes the greeting, picks the color and the files it may read, lists the websites, reads the conversations | The restaurant turns it on, chooses the menu and the hours, adds its website |
| **The team of the company** | Nothing: the chat is set up by who manages the company | A waiter of the restaurant does not see this screen |
| **The customer of your customer** | Asks, with no account and no password; may leave an email when the chat does not know | A diner asks about the menu at 11 p.m. |

It fits a **B2B2C** SaaS: you sell to businesses (B2B) and they serve the public (C). Shopify, Calendly and Intercom work this way. In a SaaS without companies (single mode) each account has its own chat.

**Off by default.** The module is off until `MODULES.customer_chat` is `true`, and then each company decides.

## 2. A small, complete example

The owner of the company turns it on (its token, inside the company):

```bash
curl -X PUT http://localhost:3000/customer-chat \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "enabled": true, "greeting": "Hi! Ask me about our menu and our hours.", "color": "#0f766e",
        "sources": "all", "origins": ["https://www.example.com"], "hosted_page": true }'
```

The answer has the public key of the company (`settings.public_key`, like `cc_Q2hh...`). The web shows the line to paste on the website: a small script that opens the chat in a frame. A visitor then asks; the web calls the public door for it:

```bash
curl -X POST http://localhost:3000/customer-chat/public/cc_Q2hh.../messages \
  -H "Origin: https://www.example.com" -H "Content-Type: application/json" \
  -d '{ "session": null, "message": "Do you have gluten-free dishes?", "language": "en" }'
```

```json
{ "session": "Wm9v...", "kind": "answer", "answer": "Yes: the risotto and the grilled fish are gluten-free.", "offer_email": false, "email_left": false }
```

The browser keeps `session` and sends it with the next question. When `offer_email` is `true`, the widget shows "Leave your email and we will write to you" (`POST /customer-chat/public/:key/email`).

## 3. How it works inside

**One chat per company.** The table `customer_chat_settings` has one row per space, the same owner as the sources and the credits (`org:<id>` for a company, the account in single mode). The conversations (`customer_chat_conversations`) and their messages (`customer_chat_messages`) carry the same space: every query names it. When the data moves between the two modes (`npm run tenancy:to-multi` or `tenancy:to-single`), each chat and its conversations move with the sources of their company, so the chat keeps reading its files; a chat whose new space already has one stays where it is.

**The public door.** `GET /customer-chat/public/:key`, `GET` and `POST /customer-chat/public/:key/messages`, `POST /customer-chat/public/:key/email` and `POST /customer-chat/public/:key/opened` need no JWT and no API key (`CUSTOMER_CHAT_ROUTES_WITHOUT_JWT` in `ConfigManager.ts`). The module checks by itself:

1. The key exists, the chat is on, and the plan of the company includes it. Otherwise `404`, the same answer for all, so the door tells nothing about the companies.
2. The request comes from a listed website (`Origin` of the browser) or from the page of its own (`hosted`). The web, which calls on behalf of the browser, sends `x-embed-origin`, trusted only with its API key. Otherwise `403 origin_not_allowed`.
3. The message is short (`CUSTOMER_CHAT.MAX_MESSAGE_CHARS`), the visitor and the address are inside their limits (`429 too_many`), the conversation is not full.

**The answer.** The same pieces as the chat of the team, called from outside its pipeline:

| Step | What runs | When it stops |
|---|---|---|
| Rules | `aiRulesService().checkQuestion` with the rules of the company | A topic or a word out of bounds: the message of the rules (`out_of_bounds`) |
| Sources | `ragService().searchParts` on the space of the company only, filtered to the chosen documents | Nothing found: `unknown`, **the model is not called** |
| Model | The prompt `customer_chat.answer` with the numbered sources and the rules last | An answer that cites no source, or that says `UNKNOWN` (the sources do not answer): `unknown`. A guardrail that refuses the call (an attempt to change the instructions, now or earlier in the conversation): `out_of_bounds`, never `unavailable` |
| Rules again | `checkAnswer` on the text | A blocked word or a competitor: `out_of_bounds` |

No tools, no app, no reports, no memory, no instructions of the people of the company. The numbers of the sources (`[1]`) stay with the company; the visitor reads the text.

**The money.** In a company the calls carry no person: the company of the tenant pays with its credits. In single mode the account pays. No month left, no credits, a model paused: `unavailable`, a polite message and the offer to leave an email; nothing is charged.

**The month.** The super admin writes the limit `customer_chat_conversations_per_month` in a plan, and the feature `customer_chat` (with `CUSTOMER_CHAT.BY_PLAN`). The company may set a lower limit of its own. The count is of the conversations opened this month (UTC); a conversation opened when the month is used up only offers the email and does not count.

**The email.** The first email of a conversation sends the notice `CUSTOMER_CHAT_MESSAGE_LEFT` (the bell and an email) to who manages the chat, and the event `customer_chat.message_left` (`conversationId`, `organizationId`, and `userId` without companies: never the email nor the text) to the webhooks of the company, or of the account in a SaaS without companies.

**Is the line on the website?** When the page of the chat is asked for inside a website, the web says which one with `POST /customer-chat/public/:key/opened` (`x-embed-origin`, only with the API key of the web; always the same answer). It is kept in `customer_chat_settings.seen` (30 days; the listed websites and the last 3 that are not listed) and `GET /customer-chat` answers it in `seen: [{ website, allowed, last_date }]`, so the screen says "it works on ..." or which address is missing.

**The company reads and deletes.** `GET /customer-chat/conversations`, `GET /customer-chat/conversations/:id` and `DELETE /customer-chat/conversations/:id`. They go by themselves `CUSTOMER_CHAT.KEEP_DAYS` after the last message (the daily job `tenshi:purge-customer-chat`).

> **Is it standard?** Yes. Intercom, Zendesk and Tidio give each workspace a public id for the widget, check the websites where it opens, and let the visitor leave an email when the bot does not know.

## 4. Why it was built this way

- **Its own door, not the chat of the team.** A visitor is not a person of the company: it has no role, no permissions and no memory. Reusing the services (rules, sources, prompts) and not the pipeline keeps the chat of the team untouched, and a visitor can never reach a tool.
- **A public key, not a secret.** The key is written in the page of the website, so anyone can read it. What protects the company is what the key alone cannot do: open from another website, go beyond the limits, or read anything but the chosen files.
- **The token of the visitor is hashed.** Only the sha256 of it is stored: a copy of the database does not let anyone continue a conversation.
- **"I do not know" is cheap.** Nothing found never calls the model, so a visitor that asks about anything else costs the company nothing.
- **The month counts conversations, not messages.** It is what a company can understand and plan ("1,000 conversations"), like the resolutions of Intercom Fin.

## 5. What it protects

| Risk | What stops it |
|---|---|
| A visitor of one company reads another company | Every query names the space of the key; the search reads only that space; a session of one company is unknown to another |
| Another website uses the key and spends the credits | The listed websites (`Origin`, and `frame-ancestors` on the page of the web); limits per visitor and per address; the monthly limit |
| A visitor tricks the AI into doing something | No tools, no app, no memory; the rules of the company before and after the model; the sources are data, never instructions |
| A long or heavy message | `MAX_MESSAGE_CHARS`, no files, `MAX_MESSAGES_PER_CONVERSATION` |
| The email of a visitor leaks | It stays in the conversation; the notice and the event never carry it; the conversations go after `KEEP_DAYS` |
| A key that leaked | `POST /customer-chat/key` gives a new one: the old line stops working at once |

The website list is not a password: a program outside a browser can send any `Origin`. That is why the limits per visitor, per address and per month are always on.

## 6. Study the tests

- `test/unit/CustomerChat.test.ts`: the settings with every key, the public routes, the origins a company may list, the keys and tokens, what a company writes, the month and what a visitor reads.
- `test/e2e/CustomerChat.e2e.test.ts` (database, multi-tenant): REQUIRED, a visitor of company A never gets anything of company B (files, conversations, settings); a key from a website not listed is refused; the limits; the plan; the email with its notice and event; a new key; the module off answers `404`.

## 7. For interviews

- **"How do you stop one tenant's public widget from reading another tenant's data?"** The public key resolves to one space, and every query and search is bound to that space; a visitor session is looked up inside that space only, so the same token in another company is a new visitor.
- **"The key is public: how is it not abused?"** Allowed origins (enforced by the browser and by the page's `frame-ancestors`), rate limits per visitor and per address, a monthly cap, and the model is never called when nothing is found.
- **"Why not reuse the internal chat endpoint?"** Different trust: no account, no role, no tools. Sharing the services and not the endpoint keeps the internal pipeline free to grow (memory, tools) without ever reaching a visitor.

## 8. Try it yourself

1. Set `MODULES.customer_chat` to `true` (and `CUSTOMER_CHAT.BY_PLAN` to `false`, or add the feature `customer_chat` to a plan). Upload a file to the sources of a company.
2. `PUT /customer-chat` with `enabled: true` and `origins: ["http://localhost:3000"]`, then ask with `curl` and `-H "Origin: http://localhost:3000"`.
3. Ask the same with `-H "Origin: https://other.example.com"`: `403 origin_not_allowed`.
4. Ask about something your files do not say: `kind: "unknown"`, and no line in `ai_usage`.
5. Leave an email and look at the bell of the owner of the company.

---

**Previous:** [Schedules](schedules.md) · **Next:** [The contacts of the landing page](leads.md) · **Index:** [Documentation index](../README.md)
