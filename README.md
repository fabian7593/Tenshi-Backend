[![Tenshi](https://raw.githubusercontent.com/fabian7593/Tenshi/main/00_external_information/imgs/tenshi_background.png)](https://github.com/fabian7593/Tenshi-Backend)

# Tenshi

**Tenshi: the AI SaaS framework**

*An open-source TypeScript backend with everything a SaaS needs (login, roles, billing, multi-tenant, files) and AI built in (credits, agents, RAG), as modules you turn on or off.*

**English** · [Español](README.es.md)

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/fabian7593/Tenshi-Backend)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-docs%20and%20course-1f6feb)](https://fabian7593.github.io/Tenshi-Website/)

**Website:** every guide of the backend and the front end, and the course, in English and Spanish, with search: [fabian7593.github.io/Tenshi-Website](https://fabian7593.github.io/Tenshi-Website/)

## What is Tenshi
Tenshi is an open-source backend framework for **TypeScript, Express and TypeORM**. It gives you a layered architecture and the parts every serious API needs (auth, roles, billing, AI, files, queue), so you write only your business rules.

## Why use it
- **Batteries included:** login, 2FA, roles and permissions, multi-tenant, billing, payments, AI credits, cache, uploads and more, each one a module you turn on or off.
- **Safe by default:** payments without double charges, tenant isolation that fails closed, signed webhooks, guardrails for AI.
- **Generator first:** one command writes a whole module (entity, migration, service, routes, tests, OpenAPI).
- **Built for AI:** agents that resume, RAG, MCP server and client, prompts and evals.
- **Easy to learn:** every guide explains what, why, and how, with real responses and interview questions.
- **Made to grow:** your code lives in `src/`, the framework in `tenshi/`; upgrade without merge pain.

**New in 2.5:** [the newsletter](docs/en/modules/notifications-and-email.md#33-the-newsletter-news-only-for-who-says-yes), with news only for who says yes, and a server that keeps answering with many payments or sign-ups at the same moment. Every version is in the [changelog](CHANGELOG.md).

## Quick start with Claude Code
In an empty folder:
```text
/plugin marketplace add fabian7593/Tenshi-Backend
/plugin install tenshi@tenshi
```

Then say **"I want a SaaS for ..."**. It asks a few short questions (also whether you want the web of Tenshi, recommended, or only this backend), downloads and installs everything, and you sign in. For the web, also `/plugin install tenshi-frontend@tenshi`. More: [The skills](docs/en/SKILLS.md#install-the-plugin).

## Quick start (3 steps)
```bash
# 1. Clone
git clone https://github.com/fabian7593/Tenshi-Backend.git my-app
cd my-app
npm ci

# 2. Install the project: pick a shortcut (Basic, SaaS, SaaS with AI, or one by one),
#    and it writes a small config, one file per environment, the database and the super admin
npm run tenshi init

# 3. Start
npm run dev
```
Check it: `curl http://localhost:3000/health`. You need Node.js 22.13+ and MariaDB 11.7+ (or MySQL 8+, PostgreSQL 14+ or SQL Server 2022+: [which one to choose](docs/en/DATABASES.md)). Full steps: [Getting started](docs/en/GETTING-STARTED.md). For CI/CD: `npm run tenshi config check -- --env=staging` (names, never values). For an LLM: `npm run tenshi map` writes `.tenshi/map.md`, the whole project in one file to read first.

## The modules
| Module | What it does | Guide |
|---|---|---|
| `auth`, `oauth`, `users` | Register (with the box of the news, if you want it), login, JWT sessions, OAuth | [Authentication](docs/en/modules/auth.md) |
| `auth` (2FA) | TOTP codes and recovery codes | [2FA](docs/en/modules/two-factor.md) |
| `roles` | Roles, permissions, levels | [Roles and permissions](docs/en/modules/roles-and-permissions.md) |
| `organizations` | Multi-tenant organizations | [Multi-tenant](docs/en/modules/multi-tenant.md) |
| `billing` | Plans, subscriptions, coupons | [Billing](docs/en/modules/billing.md) |
| `payments` | Stripe, PayPal, Tilopay, manual; reconciliation | [Payments](docs/en/modules/payments.md) |
| `credits` | AI credits wallet and ledger | [AI credits](docs/en/modules/credits.md) |
| `cache` | Memory or Redis cache, ETag | [Cache](docs/en/modules/cache.md) |
| `queue` | Durable jobs and cron | [Queue and jobs](docs/en/modules/queue-and-jobs.md) |
| `ai` | AI providers, chat, resumable agents | [AI and agents](docs/en/modules/ai-and-agents.md) |
| `embeddings`, `rag`, `semantic`, `vector` | Vectors, hybrid search, answers with citations | [Embeddings and RAG](docs/en/modules/embeddings-and-rag.md) |
| `ai` (guardrails) | OWASP LLM Top 10 protections | [Guardrails](docs/en/modules/guardrails.md) |
| `mcp` | MCP server and client | [MCP](docs/en/modules/mcp.md) |
| `reports` | Questions about the data in words, dashboards, Excel, PDF and PowerPoint | [Reports](docs/en/modules/reports.md) |
| `schedules` | Tasks of the AI and dashboards that run by themselves, as each person | [Schedules](docs/en/modules/schedules.md) |
| `customer_chat` | A chat on the website of each company that answers its customers from the company's files | [Customer chat](docs/en/modules/customer-chat.md) |
| `leads` | The contacts of the landing page: who asked for a demo or joined the waiting list | [Contacts](docs/en/modules/leads.md) |
| `prompts` | Versioned prompts, A/B, evals | [Prompts and evals](docs/en/modules/prompts-and-evals.md) |
| `webhooks` | Signed outgoing webhooks | [Webhooks](docs/en/modules/webhooks.md) |
| `uploads`, `document` | Resumable uploads (tus), downloads, CSV, PDF text | [Uploads](docs/en/modules/uploads.md) |
| `openapi` | OpenAPI, Swagger, Postman, TypeScript client | [OpenAPI](docs/en/modules/openapi-and-generator.md) |
| `audit`, `logs` | Audit trail and logs | [Audit and logs](docs/en/modules/audit-and-logs.md) |
| `privacy` | Data export and account deletion | [Privacy](docs/en/modules/privacy.md) |
| `notification`, `email` | Notices, email providers, announcements and the newsletter | [Notifications and email](docs/en/modules/notifications-and-email.md) |
| `config`, `health`, `preferences`, `udc` | Settings, flags, health checks, dynamic lists | [Platform](docs/en/modules/platform.md) |
| Languages | Emails, receipts, notices and permissions in `en`, `es`, `pt-BR`, `zh-CN` and `ja` | [Languages (i18n)](docs/en/modules/i18n.md) |

## Where do I go next?
- **Build your SaaS and sell it** (which options to choose, the plans, the first sale): [Build and sell](docs/en/BUILD-AND-SELL.md)
- **Know what you can sell with it** (no need to program): [What you can build with Tenshi](docs/en/WHAT-YOU-CAN-BUILD.md)
- **Choose your SaaS model** (per person, team, agency) and how to charge: [SaaS models](docs/en/SAAS-MODELS.md)
- **Start building:** [Getting started](docs/en/GETTING-STARTED.md)
- **Choose the shape of your product** (plain SaaS or SaaS with companies): [Choose the shape of your product](docs/en/PRODUCT-SHAPES.md)
- **Learn step by step:** [Learning path](docs/en/LEARNING-PATH.md)
- **Understand the design:** [Architecture](docs/en/ARCHITECTURE.md)
- **Write code the Tenshi way:** [Conventions](docs/en/CONVENTIONS.md)
- **Everything else:** [Documentation index](docs/en/README.md)
- **Coming from 1.x?** [Upgrading](docs/en/UPGRADING.md)
- **Working with an AI agent?** [Working with Claude](docs/en/WORKING-WITH-CLAUDE.md)

## The Tenshi repositories
| Repository | What it is |
| --- | --- |
| [Tenshi-Backend](https://github.com/fabian7593/Tenshi-Backend) | This repository: the API, the modules, the generator and the skills |
| [Tenshi-Frontend](https://github.com/fabian7593/Tenshi-Frontend) | The app: Next.js, React and Tailwind, every screen, in five languages |
| [Tenshi-Website](https://github.com/fabian7593/Tenshi-Website) | The website: the docs of both repositories and the course, at [fabian7593.github.io/Tenshi-Website](https://fabian7593.github.io/Tenshi-Website/) |

## License
[Apache-2.0](LICENSE). Contributions are welcome: see [CONTRIBUTING](CONTRIBUTING.md) (commits are signed off with the DCO, no CLA) and the [Code of Conduct](CODE_OF_CONDUCT.md). To report a vulnerability, privately through GitHub: [SECURITY](SECURITY.md).