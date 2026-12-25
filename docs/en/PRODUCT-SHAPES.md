# Choose the shape of your product

> Español: [versión en español](../es/PRODUCT-SHAPES.md)
> **Level:** beginner  ·  **Reading time:** 15 min

Tenshi is a **template**: the same code is a plain SaaS where every account is one person, or a SaaS where people work together inside **companies** (in the code and the API, *organizations*). You choose the shape when you create the project, and you can change it later. This guide explains each shape, how to choose, how to change it and what the web (Tenshi Frontend) shows in each one. Every key and command below exists in the code.

Do you want to see each shape with a real product, who pays and how to charge? [SaaS models](SAAS-MODELS.md). Without technical words: [What you can build with Tenshi](WHAT-YOU-CAN-BUILD.md).

## Which one do I pick?

Start here. One question decides it: **who uses your product, and who pays?**

**The most common case, and the default: a personal SaaS.** No companies, no teams. Each account is one person who uses it and pays for it alone (a notes app, a habit tracker, an AI writing assistant). That is the shape `personal` with tenancy `single`. It is the simplest path: you choose nothing special, and you never need `tenancy:to-multi`, unless one day you want teams.

| Your case | Pick |
|---|---|
| Each customer is one person who pays alone (notes app, habit tracker, AI writing assistant) | **`personal`** (`single`). The default. Nothing to migrate. |
| An internal app for the team of one company | `single`. If it later needs companies: `tenancy:to-multi --strategy=shared`. |
| Each customer is a company that invites its team | `team` (`multi`) from the start. |
| I run a personal SaaS and now my customers want teams | `tenancy:to-multi --strategy=per-user`. |
| My internal app now needs companies | `tenancy:to-multi --strategy=shared`. |

Do not mix up the two words:

- `personal` is one person, **no company at all**.
- `per-user` is a way to move to `multi`: **each customer gets a company** they can invite people to.

### Example: a personal SaaS that wants teams (`per-user`)

- **Before.** A habit tracker with three customers. Each has their own plan, credits and habits. There are no companies.
- **You run.** `npm run tenancy:to-multi -- --strategy=per-user`, then set `TENANCY.MODE` to `"multi"` and restart.
- **After.** Three companies, one per customer, each named after its customer. Each customer is the **owner** of their own company and can invite people. Each plan, each credit balance and each customer's data now belong to that customer's company. You, the super admin, get no company: you run the platform. Anything whose owner is unclear stays untouched and is listed on screen for you to decide.

### Example: an internal app that needs companies (`shared`)

- **Before.** A tool used by the 12 people of one company. The boss is the super admin.
- **You run.** `npm run tenancy:to-multi -- --strategy=shared --owner=boss@company.test --name="The company"`, then set `TENANCY.MODE` to `"multi"` and restart.
- **After.** One company, "The company", with all 12 people as members (same roles as before) and the boss as its owner. All the data and the plan belong to it. More companies can be created from now on.

Not sure? Choose `personal`: you can move to `multi` later without losing data ([section 9](#9-change-the-shape-later)). The technical detail starts in section 1.

## Contents

- [Which one do I pick?](#which-one-do-i-pick)
- [1. The two modes and the four shapes](#1-the-two-modes-and-the-four-shapes)
- [2. Shape personal: a plain SaaS (`single`)](#2-shape-personal-a-plain-saas-single)
- [3. Shape team: a SaaS with companies (`multi`)](#3-shape-team-a-saas-with-companies-multi)
- [4. Shape team, solo plans](#4-shape-team-solo-plans)
- [5. Shape agency](#5-shape-agency)
- [6. The switches of a company, one by one](#6-the-switches-of-a-company-one-by-one)
- [7. Decision table](#7-decision-table)
- [8. Choose the shape when you start](#8-choose-the-shape-when-you-start)
- [9. Change the shape later](#9-change-the-shape-later)
- [10. What the web shows in each shape](#10-what-the-web-shows-in-each-shape)
- [11. Where to read more](#11-where-to-read-more)

## 1. The two modes and the four shapes

There is **one** real setting, the mode, and a few switches that go with it.

| Setting | Values | What it decides |
|---|---|---|
| `TENANCY.MODE` | `"single"` (default) or `"multi"` | Whether companies exist. It is a **restart key**: the process fixes it when it starts. `multi` also needs `MODULES.organizations` on. |
| `TENANCY.*` switches | see [section 6](#6-the-switches-of-a-company-one-by-one) | How companies behave in `multi` (who creates them, how many, seats, custom roles). They are **live**: a change applies without a restart. |

The installer groups mode and switches into four **shapes**. The shape is not stored anywhere: it is a shortcut the installer uses to write the mode and the switches. The backend tells the web which shape it is running with (`saas.shape` in `GET /app/capabilities`): `personal` for `single`, `team` for `multi`, and `agency` for `multi` with `TENANCY.SUB_ACCOUNTS` on.

| Shape | Mode | Installer flag | In one line |
|---|---|---|---|
| personal | `single` | `--shape=personal` | One account is one person. No companies. |
| team | `multi` | `--shape=team` | People create and join companies; every customer is a company. |
| team, solo plans | `multi` | `--shape=team-solo` | The same as team, also sold to one person (a plan with `members` = 1). The web sees `team`. |
| agency | `multi` | `--shape=agency` | An agency with a workspace for each client, a team that enters them by rules, billing by the agency or by each client (2.1l.2). |

## 2. Shape personal: a plain SaaS (`single`)

**What it is.** One account is one person. There are no companies: the data, the plan and the quotas belong to the **user**. The routes of the module `organizations` answer `404`. This is the default, and the cheapest to run.

**Which modules and roles it uses.**
- Modules: the core (login, users, roles, audit, privacy) plus the ones your product needs: `billing` and `payments` for plans, `email`, `notification`, `ai`, `credits`, and so on. `organizations` can stay on (it only works in `multi`).
- Roles: the **super admin** (level 100, the platform owner), the **admin** (level 80, the helper of the super admin) and the **client** (level 10, the default role of every new account). You add your own roles with `POST /roles` (see [Roles and permissions](modules/roles-and-permissions.md)).
- Billing: the owner of a subscription is the **user** (`current_owner` is the user).
- Your tables: generate them with `--personal`, so each person sees and changes only their own rows ([whose the rows are](core/modules-and-generator.md#whose-the-rows-are)).

**Example products.** A notes app, a habit tracker, a personal finance tool, an AI writing assistant for one person, a link shortener, a photo editor, a language-learning app.

**What does not exist here.** Invitations, members, seats, company roles, the company switcher. If one day your customers ask "can my team use it together?", you move to `multi` ([section 9](#9-change-the-shape-later)).

## 3. Shape team: a SaaS with companies (`multi`)

**What it is.** The customer is a **company**. A person has one account and may belong to several companies; each company has its own data, members, plan and quotas. Tenshi isolates the data of each company for you: a query never returns the rows of another company (a row of another company is "not found", `404`, never `403`).

**What changes, compared with personal.**

| Topic | In `team` |
|---|---|
| Who creates a company | Any account (`POST /organization/add`), if `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS` is `true`. The creator becomes the **owner**. With `false` the product is invite-only: nobody can start a company. |
| How many companies one account may own | `TENANCY.MAX_OWNED_ORGANIZATIONS` (default `5`, `0` = no limit). Over it: `409` with `reason` `organization_limit`. The platform super admin has no limit. |
| Fixed roles | **Owner** (`org_owner`, level 70: does everything, closes and transfers the company) and **member** (the `client` role by default, level 10, `TENANCY.MEMBER_ROLE`). The **admin** becomes the administrator of a company (level 60, only company permissions). |
| Roles per company | Off by default (`TENANCY.ORG_CUSTOM_ROLES`). On: each company edits its own copy of the role templates and makes roles of its own at levels 11 to 59. See [Roles and permissions](modules/roles-and-permissions.md), section 3.2. |
| Seats | `TENANCY.SEATS` (default `true`, needs `billing`): the plan limit `members` counts active members **plus** pending invitations. Going over answers `402` with `reason` `seats_limit`. |
| Invitations | The owner (or whoever has the permission) invites by email: `POST /organization_invitation/add`. The link lives `TENANCY.INVITATION_TTL_HOURS` (default 72 hours, at most 720), can be sent again up to `TENANCY.INVITATION_MAX_RESENDS` times (default 5) and is for one email and one use. An account whose email is proven also sees its pending invitations in `GET /me/invitations`. |
| Closing a company | `DELETE /organization/delete` by the owner. With a paid period ahead, the closing is **scheduled for the last paid day** (the owner can undo it with `POST /organization/close_undo`); otherwise it closes at once. **Nothing is deleted.** `GET /organization/close_preview` shows what would happen. |
| Billing | The owner of a subscription is the **company**: all members share its plan and quotas; changing the plan needs the permission `organization.billing`. One free trial per owner account (`PLANS.TRIAL_PER_OWNER_ACCOUNT`). |
| The platform super admin | Stays **global** (level 100). To look inside a company it enters it with `POST /me/organization`; the action is audited as a platform admin. The platform has its own screens for all the companies. |
| The token | A token is valid for **one** company. Switching companies (`POST /me/organization`) closes the current session and opens another. At login the person enters the company used last. |
| Leaving | `POST /me/organization/leave`. The last owner cannot leave (`409 last_owner`). |

**`SIGNUP_CREATES_ORGANIZATION`.** In `team` the installer turns on `TENANCY.SIGNUP_CREATES_ORGANIZATION`. It is a **hint for the web**: after sign-up it asks for the name of the first company and creates it (an invitation skips that step). The backend does not create the company by itself.

**Example products.** A project tracker, a team chat, a CRM, an invoicing tool for small businesses, a helpdesk, an HR portal, a school platform (one company per school), a company knowledge base with AI answers and credits per company.

## 4. Shape team, solo plans

The same as `team`, for a product that is bought by teams **and** by one person alone. The only difference is in your plans: a solo plan has the limit `members` = 1, so a single person gets a company of one. Nothing else changes: the installer writes the same switches as `team`, and the web reads `team`.

**Example products.** A design tool with a "Solo" plan and a "Team" plan; a time tracker for freelancers and agencies; a podcast host.

## 5. Shape agency

The agency shape is a company that serves its own clients and gives each one a workspace under it. It exists (it is no longer reserved) since 2.1l.2: `TENANCY.SUB_ACCOUNTS` turns it on and `TENANCY.SUB_ACCOUNT_BILLING` says who pays (`parent`: the agency's subscription, `each`: every workspace). The team of the agency enters the workspaces by rules, never by copied memberships; the people of a client never see the agency; a workspace can be handed over to the client. Everything is in [Multi-tenant 3.7](modules/multi-tenant.md#37-agencies-client-workspaces-21l2). The company brand that an agency shows on its workspaces is [Multi-tenant 3.6](modules/multi-tenant.md#36-branding-and-white-label-21l1) (`white_label`). When to choose it, and when a table of brands is enough, with a full example and its prices: [SaaS models](SAAS-MODELS.md#24-agency-with-client-workspaces).

What exists today (2.1p): the owner role of an agency enters every workspace from the first one (`TENANCY.AGENCY_OWNER_ACCESS`, `"all"` by default); a workspace that does not fit the plan of the agency is **paused**, never deleted, and the agency chooses which ones stay (pause and resume); every company says its `kind` (`agency`, `client` or `standard`) in `GET /me/organizations`, so the web shows the client workspaces from any company; and the platform console lists each company with its owner and its kind. See [Multi-tenant 3.8](modules/multi-tenant.md#38-what-21p-added-plan-fit-paused-workspaces-the-kind-of-a-company-and-the-console) and [Billing 3.10](modules/billing.md#310-when-what-you-have-does-not-fit-the-plan-21p).

## 6. The switches of a company, one by one

All of them live under `TENANCY` in `tenshi-config.json`. They apply only in `multi` (`GET /app/capabilities` shows `false` for them in `single`). Every one is live except `MODE`.

| Key | Default | Meaning |
|---|---|---|
| `MODE` | `"single"` | `"single"` or `"multi"`. Restart key. An unknown value (a typo like `"mutli"`) stops the start. |
| `OWNER_ROLE` | `"org_owner"` | Code of the system role of the owners of a company. |
| `MEMBER_ROLE` | `ROLES.CLIENT_ROLE` | Role of a new member when the invitation does not name one. |
| `INVITATION_TTL_HOURS` | `72` | Hours an invitation can be accepted (1 to 720). |
| `INVITATION_MAX_RESENDS` | `5` | How many times an invitation may be sent again (0 to 50). |
| `USERS_CAN_CREATE_ORGANIZATIONS` | `true` | Whether an account may create companies. Off: `403` `creation_not_allowed`. Turning it off deletes nothing. |
| `MAX_OWNED_ORGANIZATIONS` | `5` | Most companies one account may own. `0` = no limit. |
| `SIGNUP_CREATES_ORGANIZATION` | `false` (the installer sets `true` for team shapes) | Hint for the web: ask for the first company after sign-up. |
| `SEATS` | `true` | The plan limit `members` counts members plus pending invitations. Needs `billing`. |
| `ORG_CUSTOM_ROLES` | `false` | Each company edits its role templates and makes roles of its own. |
| `ORG_BRANDING` | `"off"` | `off`, `basic` (logo, color, display name) or `white_label` (also hides "powered by", a slug, the sender name). [Multi-tenant 3.6](modules/multi-tenant.md#36-branding-and-white-label-21l1). |
| `CUSTOM_DOMAINS` | `false` | A company with white label opens the app on a domain of its own (`app.agency.com`). Needs `CUSTOM_DOMAIN_TARGET`. [Multi-tenant 3.9](modules/multi-tenant.md#39-custom-domain-21q). |
| `SUB_ACCOUNTS` | `false` | The agency shape: client workspaces under a company. [Multi-tenant 3.7](modules/multi-tenant.md#37-agencies-client-workspaces-21l2). |
| `SUB_ACCOUNT_BILLING` | `"parent"` | `parent` (the agency pays) or `each` (each workspace pays). Only read with `SUB_ACCOUNTS` on. |
| `SUB_ACCOUNT_CREDITS` | `"shared"` | `shared` (the credits of the agency pay the AI of the clients it covers) or `own` (each client buys its own). |
| `AGENCY_OWNER_ACCESS` | `"all"` | `all`: the first workspace gives the owner role of the agency the admin role in every workspace (an editable rule); `none`: no rule until someone writes one. Only read with `SUB_ACCOUNTS` on. |

The full table, with the type and whether each key is live, is in [Configuration](CONFIGURATION.md#tenancy). A switch turned off never deletes data: turn it on again and everything is back.

## 7. Decision table

| If your product... | Choose | Why |
|---|---|---|
| is used by one person, with their own data and plan | `personal` | Simplest and cheapest; no isolation to pay for. |
| is sold to businesses, schools or teams that share data | `team` | Every customer is a company with members, roles, seats and one plan. |
| is bought by teams and also by individuals | `team-solo` | A company of one for the solo plan; the same product for both. |
| lets one person work for several customers (a consultant, an agency) | `team` | One account can belong to several companies and switch between them. |
| must be invite-only (no self-service company creation) | `team` with `USERS_CAN_CREATE_ORGANIZATIONS` = `false` | You create the companies; people only join. |
| each customer needs its own roles | `team` with `ORG_CUSTOM_ROLES` = `true` | Each company edits its roles. |
| has plans for a number of people ("Pro: up to 10") | `team` with `SEATS` = `true` and a plan with the limit `members` | Seats count members and pending invitations. |
| charges for each person of the team | `team` with `SEATS` = `true` and a price with `per_seat` | The company buys seats and pays price × seats ([Billing 3.12](modules/billing.md#312-per-seat-billing-21r)). |
| will have client workspaces under an agency | `agency` | Client workspaces, a team that enters them by rules, billing by the agency or by each client. |
| you are not sure | `personal` | You can move to `multi` later without losing data ([section 9](#9-change-the-shape-later)). |

## 8. Choose the shape when you start

With the interview, run `npm run tenshi init` (or the skill `tenshi-init` with an AI agent; `tenshi-saas-shape` asks you who signs in and who pays, also in a project that exists: [The skills](SKILLS.md)). It asks the shortcut first (*Basic*, *SaaS*, *SaaS with AI*, *Choose one by one*), then "What kind of SaaS is it?" with the four shapes, and, for any `multi` shape, "May each company edit the role templates and create its own roles?". The shortcuts *SaaS* and *SaaS with AI* include the module `organizations`; with *Basic* or *Choose one by one* add it yourself if you choose a `multi` shape (`--modules=organizations`), because `multi` needs it.

Without questions (a script or an agent), use the flags or an answers file (no secrets in either):

```bash
# a plain SaaS, one account = one person
npm run tenshi init -- --yes --name=my-app --db-name=my_app --db-user=tenshi --preset=saas --shape=personal

# a SaaS with companies, each company edits its roles
npm run tenshi init -- --yes --name=my-app --db-name=my_app --db-user=tenshi --preset=saas --shape=team --custom-roles=true
```

The same in an answers file (`npm run tenshi init -- --yes --answers=./answers.json`):

```json
{ "preset": "saas", "shape": "team", "customRoles": true }
```

Rules the installer checks:
- `--tenancy=single|multi` and `--shape` go together: if you say only one, the other follows (`single` is `personal`; `multi` is `team`). `personal` needs `single`; the other three need `multi`.
- `--custom-roles` needs `multi`.
- `multi` needs the module `organizations` (the companies): if the shortcut or `--modules` does not include it, the installer **turns it on for you, with what it needs, and says so** ("organizations was turned on because tenancy "multi" needs it"). If the project has no such module it stops with a clear message and writes nothing.
- It writes `TENANCY.MODE` always, and, for `multi`, the switches of the shape: `SIGNUP_CREATES_ORGANIZATION` (`true` for every shape but `personal`), `SEATS` (`true`), `SUB_ACCOUNTS` (`true` only for `agency`) and `ORG_CUSTOM_ROLES`. The keys it does not name keep their defaults.

What the installer wrote, for a `team` project:

```json
{
  "TENANCY": {
    "MODE": "multi",
    "SIGNUP_CREATES_ORGANIZATION": true,
    "SEATS": true,
    "SUB_ACCOUNTS": false,
    "ORG_CUSTOM_ROLES": false
  },
  "MODULES": { "organizations": true, "billing": true }
}
```

## 9. Change the shape later

The same database schema serves both modes: the module `organizations` creates its tables in every installation and the `tenant_id` column of the tenant tables always exists (empty in `single`). So changing the mode is a **data** change, done by four commands. All of them read the active configuration, write a **backup** (`.sql`, in `backups/` or the folder of `--backup-dir=`) of the tables they change before touching anything, ask you to write a confirmation phrase (or take it from `--confirm="..."` in a script), and never delete a row.

| Command | What it does |
|---|---|
| `npm run tenancy:status` | Read only. Prints the configured mode, the number of companies, for each tenant table how many rows have no company, and how many accounts are not a member of the default company. Run it before and after anything else. |
| `npm run tenancy:to-multi` | `single` to `multi`, **with the strategy you choose**: `--strategy=shared` (one company for everybody) or `--strategy=per-user` (one company per customer). Without `--strategy` a terminal asks and a script stops, naming both. Writes a backup, then, in one transaction: with `shared` it creates the **default company** (or reuses the only one there is), fills the empty company column of every tenant table with it, makes **every account a member** with its current role and gives the **owner role** to the owner; with `per-user` it gives **every account that is not the super admin and is not yet in a company a company of its own** (named after the account, the account is its owner) and puts the rows of each account in its company (see "Which strategy" below). Both turn the admin role into the administrator of a company (level 60, company permissions only) and **moves the billing records of each user to the company that user owns** (step 6 below). Confirmation: `migrate to multi`. Options: `--strategy=`, `--owner=<email>` and `--name="My company"` (only for `shared`; default owner: the oldest active super admin), `--backup-dir=`. It can run again: it only fills what is still empty and gives a company to the accounts that still have none. |
| `npm run tenancy:to-single` | `multi` to `single`. **Refused while there is more than one company** (their rows would mix): close or merge them first. With one or none it writes a backup and gives the admin role back its `single` shape (level 80, its permissions) and **moves the billing records of the company to its owner**. Confirmation: `migrate to single`. The company and its members stay in the tables. |

**Move to `multi`, step by step.**

1. Make sure the module is on (`npm run tenshi module status`; `organizations` must be on: `npm run tenshi module enable organizations` if the project started as `single` without it) and that you have a copy of the database you trust.
2. `npm run tenancy:status`: read how many rows and accounts will be affected.
3. `npm run tenancy:to-multi -- --strategy=shared --owner=owner@example.com --name="My company"` (or `--strategy=per-user`; see "Which strategy" below) and write `migrate to multi` when it asks. Note the backup file it prints.
4. Edit `tenshi-config.json`: `TENANCY.MODE` to `"multi"` (and the shape switches you want: `SIGNUP_CREATES_ORGANIZATION`, `SEATS`, `ORG_CUSTOM_ROLES`). **Restart** the app: the mode is fixed at start.
5. Check: `npm run tenancy:status` again (no rows without a company), then sign in as the owner and read `GET /me/context` (`organization` is the default company) and `GET /app/capabilities` (`tenancy: "multi"`, `saas.shape: "team"`).
6. **Subscriptions and credits.** In `multi` the owner of a subscription is the company, so `to-multi` moves, in the same transaction, what a **user** owns to the company that user **owns**: the current subscription (with its changes and periods), the usage counters, the free trial, the redeemed coupons and the credit wallet (with its ledger). It is an `UPDATE` of the owner columns: nothing is deleted, and running it again moves nothing more. It prints a summary of the owners it moved. **It never guesses**: an owner with no clear answer keeps every record where it was, and is listed in the summary under "Left as they are" so that **you** decide. The cases: a user who owns **no** company (an ordinary member: in a plain SaaS that is almost everybody, because the default company has one owner), a user who owns **several**, a company with **several owners**, and two sides that already hold the same kind of record (two current subscriptions, two wallets, two trials or the same usage counter of one period: they are not merged). For those, give the company its plan by hand (`POST /me/subscription` as its owner) or fix the data (for example, leave one owner) and run `to-multi` again. Then review your plans (a plan with the limit `members` if you want seats). If the product has no paying customers yet, there is nothing to move.

**Which strategy.** `npm run tenancy:status` shows what each one would do (how many companies, how many rows per table, what it would stop on) before you choose. `per-user` needs each module to say **whose a row is** (`ownedBy` in its `tenantEntities`: the column with the account, or the parent the row follows; the modules that come with Tenshi and the code the generator writes already do). A table with rows that have no company and no declared owner stops the move, and the message says what to declare or to use `shared`. Rows whose account does not exist, is deleted or is the super admin stay without a company and are listed. Details: [Multi-tenant, section 3.4](modules/multi-tenant.md#34-moving-an-existing-app-to-multi-tenant).

**Move back to `single`, step by step.** `npm run tenancy:status` (one company or none), `npm run tenancy:to-single`, write `migrate to single`: besides the admin role, the billing records of the company go back to its owner (the user; their `tenant_id` is empty again), by the same rules and with the same summary (a company with no active owner or with several, or a user who already has a current subscription, wallet, trial or counter of the same period, stays as it is and is listed). Then set `TENANCY.MODE` to `"single"` and restart. Members stay in their table and the routes of companies answer `404` again.

**What you cannot undo.**
- A backup exists, but Tenshi has **no command that restores it**: it is your safety net for a person with database access, not an undo button.
- `to-single` is refused with more than one company: once companies are many, you cannot go back without first closing or merging them yourself (closing deletes nothing).
- After `to-multi`, new accounts are no longer alone: they need a company (the web asks for it, or an invitation). Accounts created before are all members of the default company.
- The mode needs a restart, and the web reads the new mode from `GET /app/capabilities` within a few seconds (the answer is cached for 5 seconds).
- Switches (`SEATS`, `ORG_CUSTOM_ROLES`, `USERS_CAN_CREATE_ORGANIZATIONS`) can be turned on and off at any time and never delete data.

## 10. What the web shows in each shape

Tenshi Frontend (the web that goes with Tenshi) **adapts by itself**: it reads two public answers of the backend and follows them; you do not configure the web per shape. The answers are:

- `GET /app/capabilities` (no login needed): `tenancy` (`single` or `multi`) and `saas` with `shape`, `signup_creates_organization`, `users_can_create_organizations`, `max_owned_organizations`, `seats`, `org_custom_roles`, `org_branding`, `custom_domains`, `sub_accounts`.
- `GET /me/context` (signed in): the user, the role, the permissions, the active company (`organization`, `null` without one), `can_create_organization` (and `create_organization_denied` with the reason when it is `false`), and `pending_invitations`.

The only file setting of the web is `SAAS.SHAPE` of `tenshi-frontend-config.json` (`"auto"` by default, which follows the backend). `"personal"` or `"team"` are used only when the backend does not answer, and the backend always wins.

| Screen or area | `personal` | `team` |
|---|---|---|
| Sign-up | Creates the account and enters. | Creates the account, then the **welcome** step asks the name of the first company (when `signup_creates_organization` is on and the person came without an invitation). With an invitation it joins that company instead. |
| Company switcher | Not shown. | Lists the companies of the account (`GET /me/organizations`) and switches (`POST /me/organization`); it links to the pending invitations. |
| Welcome (`/welcome`) | Not shown. | For an account that is in no company yet: one step, the name of the company (when `can_create_organization` is on). The invitations that wait for the account are listed above the form. When the account may not create companies (invite-only), it says it waits for an invitation. |
| My account, then Companies (`/account/companies`) | Not shown (answers not found). | The companies of the account (the same list as the switcher) and, below, the invitations that wait for it: joining one enters that company. |
| Company settings (`/org/settings`) | Not shown. | The tab General (the name of the company, read only without the permission to edit) and the danger zone: leave the company, and, for the owner, close it (with the banner and the undo of a scheduled closing). |
| Members, invitations, company roles, billing of the company | Not shown. | The menu shows each area only to a role that has its permission (`organization.member_read`, `organization.role_manage`, `organization.billing`...); the roles area also needs `org_custom_roles` on. |
| Platform area (`/platform/...`) | Users, roles, audit and notifications, for the platform roles. | The same, plus the list of **all the companies** of the platform. |
| Billing | The plan of the user. | The plan of the company; only whoever has `organization.billing` changes it. |
| Menus and buttons | From the permissions of `GET /me/context`. | The same, with the permissions of the role **inside the active company**. |

If a project turns a switch off (for example `USERS_CAN_CREATE_ORGANIZATIONS` to `false`), the web hides "create a company" on its own at the next read of the capabilities and shows the reason from `create_organization_denied`; the backend judges every request anyway.

## 11. Where to read more

- [SaaS models](SAAS-MODELS.md): each model with a real product, its switches, how to charge, what you can do and what you cannot.
- [What you can build with Tenshi](WHAT-YOU-CAN-BUILD.md): the same for people who decide the business, without technical words.
- [Multi-tenant (organizations)](modules/multi-tenant.md): isolation, members, invitations, closing, the 2.1 additions, tests to study.
- [Roles and permissions](modules/roles-and-permissions.md): levels, scopes, roles per company.
- [Configuration](CONFIGURATION.md#tenancy): every `TENANCY` key and whether it is live.
- [Billing](modules/billing.md): who owns a subscription in each mode, seats and trials.
- [Getting started](GETTING-STARTED.md): the installer and its shortcuts.
- [Authentication](modules/auth.md): `GET /me/context` and sign-up.
