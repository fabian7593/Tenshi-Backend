# Who decides what: the four levels

> Español: [versión en español](../es/WHO-DECIDES-WHAT.md)
> **Level:** beginner  ·  **Reading time:** 15 min

A SaaS has many switches: a module, a feature of a plan, a setting of a company, a choice of a person. This guide says
**who** turns each one on, so nobody looks for a button in the wrong place.

**An example to keep in mind.** You build a SaaS for restaurants with Tenshi. Webhooks (notices to other systems) go
through four hands before a restaurant uses them:

1. **You, who build the SaaS**, turn the module on in `tenshi-config.json`: from now on webhooks exist.
2. **The super admin** (you again, running the business) decides that only the Pro plan includes them.
3. **The owner of a restaurant** on Pro adds a destination: "when a payment arrives, add a row to our spreadsheet".
4. **Each person** chooses what reaches them: a waiter turns off the emails of the notices they do not need.

## Which one do I choose

| You want to… | Level | Where |
|---|---|---|
| Have a piece or not have it at all (webhooks, the AI, companies) | 1, the project | `MODULES` in `tenshi-config.json` |
| Show a piece to some people first (a beta) | 1, the project | `FEATURE_FLAGS` |
| Sell a piece only in some plans, or limit how much | 2, the super admin | Platform › Business › Plans |
| Let a company decide for its team (its roles, its AI, its integrations) | 3, a company | The company page |
| Let each person choose (language, theme, emails) | 4, a person | Account |

## The four levels

| Level | Who | What they decide | Example |
|---|---|---|---|
| **1. The project** | Whoever builds the SaaS (a developer, or you with the skills) | What **exists**: the modules, the feature flags, the pieces of the AI, the kind of SaaS | "Our SaaS has webhooks and AI, and no agencies" |
| **2. The super admin** | The owner of the SaaS, running the business | What **each plan includes**: features, limits, prices, credits | "Webhooks only in Pro; 3 destinations at most" |
| **3. A company** | Its owner and its admins | What **its team** uses: roles, its AI settings, its integrations | "Our AI answers only from our files" |
| **4. A person** | Each person | **Their own** choices: language, theme, which notices also arrive by email | "Send me the payments by email, not the rest" |

Five rules:

1. **Each level only narrows the one above.** A plan cannot include what the project does not have; a company cannot
   give its team what its plan does not include.
2. **Off in the project means it does not exist.** Not in the menu, not in the search of screens (Ctrl+K), no button,
   the page stays closed and the API answers `404`. Its data stays in the database, ready for when it is turned on.
3. **The web never decides.** It shows what the backend says is on. `FEATURES` of `tenshi-frontend-config.json` can only
   hide a piece the backend offers, never show one it does not.
4. **"Not in your plan" is not "off".** A piece that the plan of a company does not include shows "Change plan" to its
   owner: it exists, it is for sale.
5. **Without companies, level 3 is skipped.** In a SaaS for one person (`TENANCY.MODE: "single"`), the person decides
   what a company would.

### Why the super admin cannot turn a module on

Because a module is code, not a setting. Turning one on can need new tables, the keys of a provider (payments, email,
an AI model) and a restart, and the code of your SaaS may depend on it being there or not. So whoever builds the SaaS
decides it, with the code, in the configuration. The super admin runs the business on top of what exists: plans,
prices, companies, credits. That is how the big platforms split it too: what is installed is one decision, what each
customer pays for is another.

The super admin can still **see** which modules are on: **Platform › Operations › Modules**, read only. Each module
says whether it is on, since when, what it needs and whether its data is kept while off.

## The inventory of switches

Every module, what it turns on and where it shows. When a module is off, nothing of the column "Where it shows" is
there, and its routes answer `404`. Core modules are always on, whatever `MODULES` says.

| Switch | What it turns on | Where it shows when on | Its test |
|---|---|---|---|
| `MODULES.auth` | Sign-in, sessions, two-step sign-in | Sign-in pages, Account | Always on |
| `MODULES.config` | Settings and the list of modules | Platform › Operations › Modules | Always on |
| `MODULES.health` | The health check of the hosting | Nowhere (only the hosting asks) | Always on |
| `MODULES.users` | The accounts | Platform › People › Users | Always on; `switches.spec.ts`, "users off" |
| `MODULES.roles` | Roles and permissions | Platform › People › Roles | Always on; "roles off" |
| `MODULES.logs` | The logs of the application | Platform › Operations › Logs | Always on |
| `MODULES.audit` | Who did what | Platform › Operations › Audit log | Always on; "audit off" |
| `MODULES.privacy` | Consents, data export, deleting an account | Account | Always on |
| `MODULES.oauth` | Sign in with Google, Microsoft… | Buttons of the sign-in page | backend |
| `MODULES.organizations` | Companies, teams, invitations | Platform › People › Companies; the company page | "organizations off" |
| `MODULES.udc` | Lists of choices of the forms | Platform › Lists, and inside the forms | backend and web |
| `MODULES.leads` | The contacts of the landing page: who asked for a demo or joined the waiting list | The form of the landing page; Platform › Contacts | backend and web |
| `MODULES.notification` | The bell, notices, templates | Platform › Operations › Notifications; the bell | "notification off" |
| `MODULES.email` | Sending email, and the announcements of the super admin | Platform › Operations › Email | backend and web |
| `MODULES.document` | PDFs such as receipts | The pages that make them | backend |
| `MODULES.cache` | Faster pages | Platform › Operations › Cache | backend and web |
| `MODULES.queue` | Background tasks | My tasks; Platform › Operations › Background tasks | backend and web |
| `MODULES.webhooks` | Notices to other systems | Company › Webhooks; Account › Webhooks without companies; Platform › Integrations › Webhooks | backend and web |
| `MODULES.preferences` | Language, theme, notices of each person, and the feature flags | Account; Platform › Operations › Feature flags (read only) | backend and web |
| `MODULES.billing` | Plans and subscriptions | Platform › Business; Subscription | "billing off" |
| `MODULES.payments` | Charges, receipts, refunds | Checkout, payment methods, Platform › Business › Payments | backend |
| `MODULES.credits` | AI credits | Credits; Platform › Business › credits | "credits off" |
| `MODULES.ai` | The AI: chat, sources, agents | Workspace › AI; the company AI tab; Platform › AI | "ai off" |
| `MODULES.rag` | The sources of the AI | Workspace › AI › Sources | backend |
| `MODULES.prompts` | Saved instructions of the AI | Platform › AI › Prompts | "prompts off" |
| `MODULES.embeddings` | Search by meaning | Platform › AI › Search | backend |
| `MODULES.vector` | Large search libraries | Nowhere (storage) | backend |
| `MODULES.semantic` | Reused AI answers | Nowhere (it saves credits) | backend |
| `MODULES.reports` | Reports | Workspace › Reports | "reports off" |
| `MODULES.schedules` | Work the AI does by itself | Workspace › Scheduled | "schedules off" |
| `MODULES.uploads` | Uploads and imports | The upload tray; Import in the lists; Platform › Operations › Files | backend and web |
| `MODULES.mcp` | Connect your AI (Claude Desktop, Cursor…) and the AI tools of the agents | Account › Connect your AI; Company › Connect your AI (its switch); Platform › Integrations › AI tools | backend and web |
| `MODULES.openapi` | The documentation of the API | `/docs` for developers | backend |
| `MODULES.customer_chat` | The chat for the customers of each company | The company page › Chat for your customers; the chat on its website | backend and web |

"backend" in the column of the test means the backend tests close its routes (`test/unit/ModuleRegistry.test.ts`); a
name in quotes is a test of the web (`e2e/switches.spec.ts`) that turns the module off and checks the menu, the search
of screens and the page.

The other switches:

| Switch | Level | What it does | Read more |
|---|---|---|---|
| `TENANCY.*` | 1, the project | The kind of SaaS: one person, teams, agencies | [SaaS models](SAAS-MODELS.md) |
| `FEATURE_FLAGS.<name>` | 1, the project | A piece for some roles, some people, a percentage or some plans | [Configuration](CONFIGURATION.md#feature_flags) |
| `AI.FEATURES.<PIECE>` | 1, the project | Each piece of the AI: chat, agents, sharing… | [Configuration](CONFIGURATION.md) |
| `AI.MEMORY.MODE` | 1, the project | Whether the AI may remember things between conversations: `off`, `explicit` (only when asked) or `automatic` | [AI and agents](modules/ai-and-agents.md) |
| `FEATURES` of the web | 1, the project | Hides a piece in the web (never shows one the backend does not have) | The web docs |
| What a plan includes | 2, the super admin | Features and limits of each plan, such as `webhooks` and `customer_chat` | Platform › Business › Plans |
| Settings of a company | 3, a company | Roles, AI, integrations, brand | The company page |
| Its people use the memory of the AI | 3, a company | Lets its people use the memory, or not (`ai.knowledge`) | Company › AI |
| Its webhooks | 3, a company | Where its events go, which ones, pause or delete them (`webhook.manage`) | Company › Webhooks |
| Its chat for customers | 3, a company | On or off, what it may read, its websites and its monthly limit (`ai.customer_chat`) | Company › Chat for your customers |
| Its people connect their own AI | 3, a company | Turns off the AI keys of all its people at once (`mcp.organization`) | Company › Connect your AI |
| Preferences | 4, a person | Language, theme, notices | Account |
| What the AI remembers | 4, a person | Off by default; each person turns it on, sees, changes and deletes what it keeps, and may keep one chat private | Account › What the AI remembers |

## How it is checked

- **A test per switch:** the web turns each module off and checks that it is not in the menu, not in Ctrl+K, and that
  its page stays closed (`e2e/switches.spec.ts`). The backend checks that the routes of an off module answer `404`.
- **The inventory cannot fall behind:** a test of the backend fails when a module has no row in this guide
  (`test/unit/SwitchesInventory.test.ts`), and a test of the web fails when a menu entry does not say its module
  (`src/features/switches.test.ts`).
