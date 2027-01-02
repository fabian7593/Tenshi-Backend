# Documentation index

> Español: [docs/es/README.md](../es/README.md) · [Project README](../../README.md) · [Website, with search](https://fabian7593.github.io/Tenshi-Website/)

Every guide has the same shape: what it is, a small real example, how it works, why it was built that way, what it protects, the tests to study, interview questions and an exercise.

## Start here
| Document | What you find |
|---|---|
| [Build your SaaS and sell it](BUILD-AND-SELL.md) | Which options to choose for your case, four complete examples with their plans and prices, the super admin, the AI without losing money, and the checklist to go live |
| [What you can build with Tenshi](WHAT-YOU-CAN-BUILD.md) | For everybody, without technical words: who is who, what you can sell, how you charge, what it does not include |
| [Getting started](GETTING-STARTED.md) | Install, `npm run tenshi init`, first requests, your first feature from a spec |
| [Choosing the database](DATABASES.md) | MariaDB, MySQL, PostgreSQL or SQL Server: which one to choose, one example of each, what is different |
| [SaaS models](SAAS-MODELS.md) | Per person, team, agency or a list of brands: a real product of each one, its switches, how to charge, what you can do and what you cannot |
| [Who decides what](WHO-DECIDES-WHAT.md) | The four levels that turn things on (the project, the super admin, a company, a person) and the inventory of every switch |
| [Choose the shape of your product](PRODUCT-SHAPES.md) | A plain SaaS or a SaaS with companies: how to choose at the start, how to change later, what the web shows |
| [Learning path](LEARNING-PATH.md) | The ten steps from basics to advanced, with tests to study |
| [Glossary](GLOSSARY.md) | Every term in one line |
| [The skills](SKILLS.md) | Set up the model, the plans, the payments and the languages by answering questions: which skill for what, and the commands behind them |
| [Working with Claude](WORKING-WITH-CLAUDE.md) | Build with an AI agent: skills, rules, a sample conversation |

## The core
| Document | What you find |
|---|---|
| [Architecture](ARCHITECTURE.md) | `tenshi/` and `src/`, the layers, boot, public API |
| [Layers and a request](core/request-lifecycle.md) | One request from route to database and back |
| [Modules and the generator](core/modules-and-generator.md) | `defineModule`, install vs enable, the generator |
| [Transactions and concurrency](core/transactions-and-concurrency.md) | Atomic changes, savepoints, deadlocks |
| [Patterns](PATTERNS.md) | The design patterns used, with the real files |
| [SOLID](SOLID.md) | Each principle with an example from Tenshi |
| [Conventions](CONVENTIONS.md) | Names, errors, headers, tests, lint |
| [Decisions (ADRs)](adr/README.md) | Why each big decision was taken |

## Modules
| Guide | What you find |
|---|---|
| [Authentication](modules/auth.md) | Register, login, sessions, OAuth |
| [2FA](modules/two-factor.md) | TOTP and recovery codes |
| [Roles and permissions](modules/roles-and-permissions.md) | Levels, scopes, anti-escalation |
| [Multi-tenant](modules/multi-tenant.md) | Organizations, isolation, switching |
| [Billing](modules/billing.md) | Plans, subscriptions, coupons, proration |
| [Payments](modules/payments.md) | Providers, idempotency, reconciliation |
| [AI credits](modules/credits.md) | Wallet, ledger, reservations, 402 |
| [Cache](modules/cache.md) | Memory and Redis, tags, ETag |
| [Queue and jobs](modules/queue-and-jobs.md) | Durable jobs, retries, cron |
| [Webhooks](modules/webhooks.md) | Signed events to other systems |
| [Uploads](modules/uploads.md) | tus, Range, CSV, text extraction |
| [OpenAPI and the generator](modules/openapi-and-generator.md) | The API contract and client |
| [Audit and logs](modules/audit-and-logs.md) | Who did what |
| [Privacy](modules/privacy.md) | Export and delete data |
| [Notifications and email](modules/notifications-and-email.md) | Providers, templates, announcements and the newsletter |
| [Languages (i18n)](modules/i18n.md) | The five languages, how each person gets theirs, fonts, adding one |
| [Platform](modules/platform.md) | Settings, flags, UDC, health |

## AI
| Guide | What you find |
|---|---|
| [AI and agents](modules/ai-and-agents.md) | Providers, chat, resumable runs |
| [Embeddings, RAG and semantic matching](modules/embeddings-and-rag.md) | Vectors and hybrid search |
| [Guardrails](modules/guardrails.md) | OWASP LLM Top 10 |
| [MCP](modules/mcp.md) | Server, client, approvals, tokens |
| [Prompts and evals](modules/prompts-and-evals.md) | Versions, A/B, measuring quality |
| [Reports](modules/reports.md) | The data asked by hand, in words or in the chat |
| [Schedules](modules/schedules.md) | Tasks and reports that run by themselves |
| [Customer chat](modules/customer-chat.md) | A chat on the website of each company, for its own customers |
| [Contacts of the landing page](modules/leads.md) | Who asked for a demo or joined the waiting list |

## Operation
| Document | What you find |
|---|---|
| [Configuration](CONFIGURATION.md) | Every key of `tenshi-config.json` and every environment variable |
| [Deployment](DEPLOYMENT.md) | Build, Docker, pm2 or native cluster |
| [Security](SECURITY.md) | Ten attacks and their answers, the limits, several servers, the audit and what is up to you |
| [Testing](TESTING.md) | Unit, integration, e2e, opt-in tests, coverage |
| [Upgrading](UPGRADING.md) | How to move to a new version, up to 2.3 |
| [Translation glossary](i18n-glossary.md) | The words of the product in the five languages |

## Contribute
[CONTRIBUTING](../../CONTRIBUTING.md) · [SECURITY](../../SECURITY.md) · [CHANGELOG](../../CHANGELOG.md) · [CLAUDE.md](../../CLAUDE.md) · [AGENTS.md](../../AGENTS.md)