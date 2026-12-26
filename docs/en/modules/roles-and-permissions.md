# Roles and permissions

> **Modules covered:** `roles`
> **Level:** intermediate  ·  **Reading time:** 17 min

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

Authentication says **who** you are ([auth guide](auth.md)). Authorization says **what you may do**. In Tenshi this is **RBAC** (role-based access control): every user has **one role**, and a role is a list of **permissions** such as `document.get_all` or `payment.update`.

Roles and permissions live in the database, so an administrator can create a role or change what it can do **without a deploy**. Two safety ideas run through the whole module: every role has a **level** (a number), and nobody can give more power than they have (**anti-escalation**).

## 2. A small, complete example

**What can I do?** Any logged-in user can ask. This is the answer for a normal customer (shortened: the real list has 25 permissions).

```bash
curl http://localhost:3000/me/permissions \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "role": { "code": "CUSTOMER", "name": "Customer", "level": 10, "system_key": "client" },
    "permissions": [
      { "key": "document.create", "scope": "all" },
      { "key": "document.get_all", "scope": "all" },
      { "key": "organization.create", "scope": "all" }
    ],
    "ui": ["ui.organizations", "ui.products"]
  },
  "info": "Your permissions"
}
```

| Field | Meaning |
|-------|---------|
| `role.level` | The power of the role (client 10, admin 80, super admin 100...). Used by the anti-escalation rules. |
| `role.system_key` | `client`, `admin`, `super_admin` (and `owner` in [multi-tenant](multi-tenant.md)) for the roles that Tenshi needs; `null` for a role you created. |
| `permissions[].key` | `module.action`, in lower case. |
| `permissions[].scope` | `all` (every row) or `own` (only the rows of the user). |
| `ui` | Keys that start with `ui.`: screens or menus the front end may show. They are not routes. |

**Create a role and give it permissions** (as the super admin; the role needs `role.manage`).

```bash
curl -X POST http://localhost:3000/roles \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "code": "support", "name": "Support", "level": 50, "description": "Reads documents" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "code": "support", "name": "Support", "description": "Reads documents", "level": 50,
    "system_key": null, "is_public": false, "is_default": false, "is_org_assignable": false,
    "permission_count": 0, "permissions": []
  },
  "info": "Role created"
}
```

```bash
curl -X PUT http://localhost:3000/roles/support/permissions \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "permissions": ["document.get_all", { "key": "document.update", "scope": "own" }] }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "code": "support", "name": "Support", "description": "Reads documents", "level": 50,
    "system_key": null, "is_public": false, "is_default": false, "is_org_assignable": false,
    "permission_count": 2,
    "permissions": [
      { "key": "document.get_all", "scope": "all" },
      { "key": "document.update", "scope": "own" }
    ]
  },
  "info": "The permissions of the role were updated"
}
```

Here `document.update` has the scope `own`: this role may edit **only its own** documents. A permission without scope means `all`.

**Give the role to a user.** The user's sessions are closed so the old tokens stop and the next login carries the new role:

```bash
curl -X PUT http://localhost:3000/users/{{user_id}}/role \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "role_code": "support" }'
```

The answer is the user (`"role": "support"`, `"account_status": "active"`, ...) with `info: "The role of the user was changed (its sessions were closed)"`.

**Anti-escalation in action.** A "Manager" role (level 50) that has `role.manage` and `document.get_all` tries two things:

```bash
# a role above its own level
curl -X POST http://localhost:3000/roles ... -d '{ "code": "boss", "name": "Boss", "level": 60 }'
```

```json
{ "status": { "id": 9, "message": "Forbidden", "http_code": 403 }, "data": null,
  "info": "You can only manage roles of a level lower than yours" }
```

```bash
# a permission it does not have
curl -X PUT http://localhost:3000/roles/junior/permissions ... -d '{ "permissions": ["payment.update"] }'
```

```json
{ "status": { "id": 9, "message": "Forbidden", "http_code": 403 }, "data": null,
  "info": "You cannot give the permission \"payment.update\": you do not have it" }
```

**The role of new accounts is the exception.** The default role (`is_default`, the one a registration gets, such as
`CUSTOMER`) is given by whoever may create users or give roles **without holding its permissions**: anybody gets it by
signing up, so giving it opens nothing new. Its level must still be below the actor's (`403 forbidden_level`), and every
other role keeps the rule. `GET /roles` marks it `can_assign: true` for them.

## 3. How it works inside

**The tables** (migration `tenshi/migrations/1795478401300-RolesAndPermissions.ts`, idempotent):

| Table | What it holds |
|-------|---------------|
| `roles` | `code` (the same as `users.role_code`), `name`, `level`, `system_key`, `is_public`, `is_default`, `is_org_assignable` |
| `permissions` | the catalog: `code` (`module.action` or `ui.*`), the module that declared it, `is_scoped` |
| `role_permissions` | which role has which permission, with its `scope` (`own` or `all`) |
| `tenshi_cache_versions` | version stamps, `permissions` among them (used for the cache) |

**Where permissions come from.** Each module **declares** its permissions in `defineModule` ([modules and generator](../core/modules-and-generator.md)). There is no screen to invent permissions by hand: the catalog is the sum of the modules.

```ts
export const invoiceModule = defineModule({
    name: "invoices",
    permissions: [
        // module + actions: invoice.create, invoice.get_all ...
        { module: "INVOICE", actions: ["CREATE", "GET_ALL", "UPDATE"], description: "Manage invoices" },
        // one key, given at the start to the admin only (grantTo: [] means nobody but the super admin)
        { key: "invoice.approve", description: "Approve an invoice", grantTo: ["admin"] },
        // the admin for every row, each client only for its own (scope "own")
        { module: "HABIT", actions: ["CREATE", "GET_ALL"], description: "Manage habits", grantTo: ["admin"], grantOwn: ["client"] },
        // the admin and the owner of the company, and its members to see them (grantMembers)
        { module: "ORDER", actions: ["GET_ALL"], description: "See the orders", scope: "organization", grantTo: ["admin", "owner"], grantMembers: true },
    ],
});
```

**The seed** (`tenshi/rbac/RbacSeeder.ts`) runs at start, in `npm run setup` and in `npm run migration:run`, under a named lock so several processes do not collide. It **only adds**: the three system roles, the permissions of every module, and the grants. A permission an administrator took away from a role never comes back; a module installed later brings its permissions to the admin the first time they appear.

**The system roles:**

| Role | Level | Notes |
|------|-------|-------|
| super admin (`SERVER.SUPER_ADMIN_ROLE`) | 100 | Has **every** permission, with no rows (it cannot lose one). Cannot be deleted or lowered. |
| admin (`ROLES.ADMIN_ROLE`, default `admin`) | 80 | Every permission of the modules except `role.manage` at first. |
| client (`ROLES.CLIENT_ROLE`, default `client`) | 10 | The **default** role at registration (`is_default`), public. |

**Checking a permission.** A route asks for it in the builder (`.requirePermission("invoice.approve")`) or, for plain Express routes, with the middleware `requirePermission("invoice.approve")`. The check runs in `GenericValidation.validateRole`, the one place every service goes through.

```mermaid
flowchart TD
    A[request with JWT] --> B[effective role of the token]
    B --> C{role has the permission?}
    C -- no --> X[403]
    C -- yes --> D{scope?}
    D -- all --> OK[run the route]
    D -- own --> E{route knows the owner field?}
    E -- no --> X
    E -- yes --> F[query limited to the rows of the user] --> OK
```

**Scope `own`.** The builder method `.setOwnerField("user_id")` says which column holds the owner. With `own` the list, the read by id and the creation are limited to rows where that column is the user. If the route has no owner field, the answer is `403`: the check **fails closed** (better to refuse than to open everything). The generator writes all of it for a table where each person has their own rows: [`--personal`](../core/modules-and-generator.md#whose-the-rows-are).

**A role of a company never reaches everybody's rows.** Some platform tables have an owner but no company (`document`, `user_notification`). When the role somebody has **inside a company** holds a `platform` permission of one of them with the scope `all` (the client role has `document.get_all`), Tenshi limits it to the rows of that person, and a route without an owner field refuses it. Only a role of the platform reaches the rows of everybody.

**The rules of the levels** (`tenshi/rbac/RoleGuard.ts`, checked inside the transaction of the change):

1. Nobody manages a role, or a user whose role is, of their **level or higher**. The super admin is the exception.
2. Nobody gives a permission they do not have, nor a **wider scope** (`own` -> `all`). Giving a role is giving all its permissions, so the same rule applies to `PUT /users/:id/role`.
3. Nobody changes their own role, and only a super admin gives the super admin role.
4. There is always **one active super admin**: the change locks the rows of the active super admins (`SELECT ... FOR UPDATE`), so two demotions at the same moment cannot leave zero (`409 LAST_SUPER_ADMIN`). The same rule covers suspending, closing or deleting that account, including `DELETE /privacy/account`.
5. In [multi-tenant](multi-tenant.md), an organization keeps an active owner, and the rules above use the role the actor has **inside** that organization.
6. In multi-tenant, the roles `admin` and owner are roles of the people **of a company**: they open nothing on the platform, so nobody gives them there. `PUT /users/:id/role`, `/user/add` and `/user/edit` answer `403 company_role`; they are given inside the company, with a membership or an invitation.

**The cache.** `PermissionService` keeps the roles in memory. When a change is made, the process calls `invalidate()` and moves the stamp `permissions`; the other processes compare the stamp every `ROLES.CACHE_CHECK_SECONDS` (1 s) and in practice on each authenticated request ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)).

**Routes** (`tenshi/builtin/role/routers/RbacRoutes.ts`):

| Route | Permission |
|-------|------------|
| `GET /me/permissions` | any JWT |
| `GET /roles`, `GET /roles/:code`, `GET /permissions` | `role.get_all`. It comes with `role.manage`, `role.assign` and `user.create`: nobody can choose a role without seeing the list |
| `POST /roles`, `PUT /roles/:code`, `DELETE /roles/:code`, `PUT /roles/:code/permissions` | `role.manage` |
| `PUT /users/:id/role` | `role.assign` |

**Who sees which role.** `GET /roles` lists only the global roles of a level **lower than the caller's**, and `GET /roles/:code` of a role at the caller's level or higher is `404`, as if it did not exist (the super admin sees all). A company owner (level 70) does not see `super_admin`, the admin role or its own role; the platform admin sees the roles below its level. It is the same rule as the roles of a company (`organization_role`) and as the one that decides who manages a role. Each role of the list says `can_assign`: whether the caller may give it to an account of the platform (rules 1 to 3 and 6), so a screen offers only what will work. A front end does not need this list to name the role of a user: `GET /user/get_all` and `GET /user/get` answer `role_name` (in the language of `Accept-Language`) and `can_manage` (whether the caller may change that account). The old `GET /role/get_all` of Tenshi 1.x still works and follows the same rule.

**Config.** `ROLES.ADMIN_ROLE` (`admin`), `ROLES.CLIENT_ROLE` (`client`; the sample file uses `CUSTOMER`) and `ROLES.CACHE_CHECK_SECONDS` (`1`); all live. Set `ROLES.CLIENT_ROLE` **before the first start** if you already have a public role. See [the configuration reference](../CONFIGURATION.md).

**Coming from Tenshi 1.x.** The roles used to live in `roles.json`. The file is not read any more. To bring it in once: `npm run roles:import -- ./roles.json`. It validates the file before touching the database, shows the plan, asks you to write `import roles`, and only **adds** roles (level 50), permissions and grants; it never removes or changes what exists, and running it twice adds nothing. See [UPGRADING](../UPGRADING.md).

**The scope of a permission (2.1).** Every permission says where it reaches: `scope: "platform"` (the whole application: every organization, the catalogs, the audit) or `scope: "organization"` (inside the active organization). It is declared in `defineModule` (`permissions: [{ key: "order.refund", scope: "organization" }]`) and stored in `permissions.scope`; `GET /permissions` shows it. Without it, a permission of a module that declares `tenantEntities` is `organization` (its rows already belong to one organization) and any other is `platform`: secure by default. It changes nothing in single mode. In multi-tenant mode the `admin` role is the administrator of an organization: level 60 (below its owner, 70), marked `is_org_assignable`, and it holds only `organization` permissions, plus the permissions of the client role (it has to hold them to give that role). The super admin is the only role seeded with `platform` permissions. Which built-in permission has which scope:

| Scope | Permissions |
|-------|-------------|
| `platform` | `user.*`, `audit.get_all`, `role.manage`, `role.assign`, `session.*`, `organization.get_all`, `plan.*`, `plan_price.*`, `coupon.*`, `subscription.*` (gifting or extending a plan), `credits.*`, `credit_pack.*`, `ai_credit_rate.*`, `credit_action_price.*` (what each action costs in credits), `cache.*`, `job.*`, `payment.*`, `embeddings.*`, `ai_prompt.*`, `mcp.*`, `document.*`, `notification.*`, `ui.audit`, `ui.roles`, `ui.sessions`, the rest of the modules without tenant entities |
| `organization` | `organization.update`, `organization.invite`, `organization.member_read`, `organization.member_manage`, `organization.billing`, `ui.organizations`, `role.get_all`, `ai.*`, `rag.*`, `upload.*`, `webhook.manage` |
| `organization`, only the owner | `organization.close`, `organization.transfer` |

`GET /me/context` answers the role, its permissions (key and scope `all` or `own`) and the `ui.*` keys of the session in one call (the same source as `GET /me/permissions`). Its `role` has `code`, `name`, `description`, `level` and `system_key`: `name` and `description` come in the language of `Accept-Language` for the roles Tenshi ships, and exactly as written for a role a company made; `description` is `null` when the role has none, and the web then writes its own text (the account menu and the profile use it to explain the role).


### 3.1 Names for people

A permission of `defineModule` can carry `texts: { en: { name, description }, es: { name, description }, "pt-BR": ... }`, one entry per language (name up to 80 characters, description up to 500; the start fails if it is longer). `GET /permissions` answers for each permission `name` and `description` (in the language of `Accept-Language` when it is [active](i18n.md), else the default one), the whole `texts` (every active language; what is missing has the English text), its `scope` and `is_ui`, so the screen that edits roles shows words instead of keys. The texts are never in the table `permissions`: the 131 permissions of Tenshi have theirs in `tenshi/data/json/i18n/permissions.<language>.json`, and the ones of your modules are in their `defineModule`, where the generator writes them ([Names for people](../core/modules-and-generator.md#names-for-people-labels-and-texts)). What a module declares wins over the files. A permission without any text answers `name: null` and the screen shows the key.

**The roles Tenshi ships.** The super admin, the admin, the client and the owner of a company also answer their `name` and `description` in the language of the request, wherever a role appears (`GET /roles`, the members, the invitations, `GET /me/context`, the platform console). Their texts are in `tenshi/data/json/i18n/roles.<language>.json`. An example with the owner role:

| What happened | A person in Spanish reads | A person in English reads |
|---|---|---|
| Nobody changed it | Dueño de la empresa | Company owner |
| The super admin renamed it to "Founder" | Founder | Founder |

- **The first text you write makes the role yours.** The column `roles.texts_key` says which texts of Tenshi a role shows; a change empties it and from then on the role comes as you wrote it, the same for everybody. If you change only the name, the description stays as you were reading it.
- **The role of the accounts that register (`client`) reads by the shape of the SaaS.** In `multi` it is a **Member** (Miembro, Membro, メンバー, 成员): a person who works in a company. In `single` it is a **Client**: a customer of the SaaS. Only the words change, never the code.
- **Saving the form without a change does not count**, in any language: the screen can send back what it showed.
- **A role you made** always comes as you wrote it. So does a role imported from a `roles.json` of 1.x ("Customer"): those are your words, not the ones of Tenshi.
- The codes (`admin`, `owner`...) never change with the language: your code compares codes, never names.

#### Member or Client: one role, two names

The role every new person gets (code `client`, level 10) has the same code, permissions and level everywhere. Only the word on screen changes, with the shape of the SaaS:

| Your SaaS | Example | Who holds it | On screen | Why |
|---|---|---|---|---|
| With companies (`multi`, B2B) | An ordering system for bakeries | A person of a bakery's team who takes orders and manages nothing | **Member** | They work inside a company. The customer of the SaaS is the company, and its owner pays. |
| Without companies (`single`, B2C) | A recipes app | Whoever signs up and uses the app | **Client** | They use the SaaS and pay for it themselves. There is no team. |

**Why not "Client" inside a company?** Because there "client" already means something else:

- in an agency, a **client** is a company the agency serves (a café that a marketing agency looks after);
- in the chat for your customers, a **client** is your customer's customer: someone who writes on the bakery's site and has no account.

If a person of the agency's team read "Client" next to their name, nobody could tell a person of the team from a company the agency serves. That is why, inside a company, the role is **Member**.

**What never changes:** the code (`client`), its permissions and its level; code compares codes, never names. The super admin, or a company with its own roles, can rename it ("Cashier", "Seller"): from then on it reads as they wrote it.


### 3.2 Roles per company

In `multi` mode with `TENANCY.ORG_CUSTOM_ROLES` on, each company can change **its own copy** of the roles and make roles of its own. Off (the default), the members work with the templates and **nothing is deleted**: turning it on again brings the company's roles back.

- **Templates and copies.** A global role marked `org_editable` (the `client` and `admin` roles at first; only the super admin changes the mark; the owner role never) is a *template*. The first edit of a company makes **its copy**: same `code` (so its members keep their role and simply get the company's version), `based_on` = the template. Its name and description start like the ones of the template, also in the language of each person, until the company writes its own. `POST /organization_role/reset?code=` deletes the copy: the template is back.
- **Own roles.** `POST /organization_role/add { code, name, level, description?, permissions? }`: level **11 to 59** (below the admin, above the member), up to 50 per company (`409 roles_limit`; the copies of the templates do not count), a code that is not a global code (`409 code_taken`). A role of its own can be given to members and invitations.
- **One code per company.** The unique index is `(scope_key, code)`, where `scope_key` is a generated column: the company id, or `''` for the global roles (MariaDB treats `NULL` as different values, so the column makes the rule real).
- **Effective role.** `PermissionService.effectiveRole(code, organizationId)`: the company's version when the switch is on, else the template; a company role that has no template falls back to `based_on` or `TENANCY.MEMBER_ROLE`. Each company's roles are cached (LRU of 500) and follow the stamp `roles:<id>` (and `permissions`): a change in one company moves only its stamp, in the same transaction.
- **Routes** (`/organization_role`): `GET get_all` and `GET get?code=` (`organization.member_read`); `GET permissions` (the permissions a company role can hold, with `can_give`), `POST add`, `PUT edit?code=`, `POST reset?code=`, `DELETE delete?code=` (`organization.role_manage`). A delete answers `409 role_in_use` while a member, an invitation that can still be accepted or the agency that collaborates has the role (an expired invitation does not keep it), and takes with it the rule of the [team access](multi-tenant.md#37-agencies-client-workspaces) for that role; every change is audited (`organization.role_created`, `role_updated`, `role_reset`, `role_deleted`) and every change takes the row of the company `FOR UPDATE`, so two edits at once go one after the other.
- **Not every company has every role.** Only the owner and the member roles are needed. The admin template is optional (the platform stops offering it with `is_org_assignable = 0`), and each company makes only the roles it needs: a company can run with an owner, a support role and members, and the owner is its super admin.
- **What each person sees.** The list and the detail show only the roles **below the actor's level, and its own role**. A role at its level or above is not listed and every route answers `404 not_found` for it, as if it did not exist: an admin does not even see the owner role, and the hierarchy of the company stays private. The screen of roles is for whoever has `organization.role_manage` (by default only the owner); the others use the list only to choose a role they may give.
- **The rules (nobody climbs).** An actor changes only roles **below its own level** (an admin never touches the admin role or another admin: `403 forbidden_level`; the roles above it answer `404`; the owner role is not editable, not even by the owner: `403 not_editable`). A permission that reaches the whole platform never goes into a company role (`403 platform_permission`), and nobody gives a permission they do not have, or with a wider scope (`403 permission_not_held`, `scope_not_held`); taking permissions away is always allowed.
- **`organization.role_manage`.** The owner always has it. It can give it to the admin by editing the company's copy of the admin role; the admin then edits only roles below 60.

Why it was built this way, and what else was considered: [ADR 0021](../adr/0021-roles-per-company.md).

### 3.3 Repairing the admin role of a multi-tenant database

If a database is already `multi` and the admin role still has level 80 or permissions of the platform scope (the start warns with `adminRoleProblems`), run `npm run tenancy:repair-roles` (`:prod` after the build). It makes the admin role what `multi` says (level 60, `is_org_assignable`, no permission that reaches the whole platform, the client and admin permissions it must hold to give those roles), after a backup of `roles` and `role_permissions` and the typed confirmation `repair roles`. It deletes no role and no user, is audited (`role.permissions_changed`, `via: "tenancy:repair-roles"`) and a second run changes nothing. A role that is **not** the super admin can still hold platform permissions such as `subscription.get_all` on purpose: used outside any company it reaches the subscriptions of all companies (inside a company it does not). The same holds for `subscription.metrics_read` (scope `platform`), the permission of `GET /subscriptions/metrics`, the business metrics (MRR, churn, revenue). It is separate from `subscription.get_all` because listing subscriptions does not need to show the revenue; the admin gets it by default and a role of a company never can. See [multi-tenant](multi-tenant.md) and [billing 3.8](billing.md).

### 3.4 Cascading rules for agencies

With `TENANCY.SUB_ACCOUNTS` on, an agency maps **its roles to roles inside its client workspaces** ([Multi-tenant 3.7](multi-tenant.md#37-agencies-client-workspaces)). The role is **resolved when the person enters**, from the agency role, a rule and a scope (`all` or `assigned`); it is never stored in `organization_members`. The ladder protects it:

- A rule never gives the **owner** role, nor a role of the author's level or above, nor a permission the author lacks. The source role must be below the author's level (the owner may map the owner role).
- A rule with scope `all` needs the permission `organization.client_manage` with scope `all`.
- A role given on the client side never changes an agency person.
- After a transfer the client may keep the agency as a collaborator with a role (never owner); the person then gets the role of the rule only when it gives nothing more than the collaborator role (a level not above it, and no permission it lacks), else the collaborator role.
- The new owner of a client workspace is one of its active members, and, like the new owner of `POST /organization_member/{id}/transfer_ownership`, counts one more company against `TENANCY.MAX_OWNED_ORGANIZATIONS` (`409 organization_limit`; the super admin has no limit).

New permissions (module `organizations`): `organization.client_read` and `organization.client_manage` (admin and owner), `organization.client_transfer` (owner).

## 4. Why it was built this way

- **One role per user.** Several roles per user would make every check ambiguous: which `role` goes in the JWT, which level counts for anti-escalation, which role does the audit show. A combination of permissions is simply **another role**, created in one request. Cost: no "user is both support and billing". If you need it later, a `user_roles` table can be added; `PermissionService.rolesOf()` is the one place that would change. See [ADR 0002](../adr/0002-one-role-per-user.md).
- **Levels plus permissions, not only permissions.** Permissions say *what* a role can do; levels say *who may manage whom*. Without levels, an admin with `role.manage` could create a role with more power than their own.
- **Database, not a file.** A JSON file needs a deploy and cannot be changed safely by several processes. A table with a version stamp can be changed live and is audited. Discarded: keep `roles.json` as a second source of truth (two sources always disagree).
- **The seed only adds.** If it re-applied the defaults on every start, an administrator could never take a permission away.
- **`own` fails closed.** A permission "only mine" on a route that does not know what "mine" is would silently become "everyone's". Tenshi answers `403` instead.
- **Modules declare their permissions** (not a central list), as part of "the module is the single source of truth" ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)).

## 5. What it protects

- **Privilege escalation**: the four rules above; the typical attack is "an admin with `role.manage` makes themselves a super admin".
- **Race conditions**: the last-super-admin check locks rows inside the transaction (see [transactions and concurrency](../core/transactions-and-concurrency.md)). Two parallel demotions leave one.
- **Stale permissions**: tokens of a user whose role changed are ended at once; other processes see the new permissions through the stamp, not after a timeout.
- **IDOR** (reading another user's row by guessing its id): the `own` scope adds the owner to the query.
- **Mistakes**: system roles cannot be deleted; a role with users cannot be deleted (`409`); an unknown permission key is refused (`400`) with a hint to `GET /permissions`.
- **Audit**: `role.created`, `role.updated`, `role.deleted`, `role.permissions_changed` and `user.role_changed` are security events, written **even when** `AUDIT.ENABLED` is false.

## 6. Study the tests

| File | Look for |
|------|----------|
| `test/unit/Rbac.test.ts` | `The rules of the levels (RoleGuard)`: `nobody manages its own level or higher, except the super admin` and `nobody gives a permission it does not have, nor a wider scope (anti-escalation)`; in `requirePermission and the scope "own"`, `a role with the scope "own" only reads, changes and creates its own rows; a route without an owner field refuses it`. |
| `test/e2e/RbacSessions.e2e.test.ts` | `GET /me/permissions: the role, its permissions and its "ui.*" keys`, `the super admin creates a role, sets its permissions and gives it to a user (whose old tokens stop)`, `escalation attempts answer 403: levels, permissions not held, own role, the super admin role`, `the last active super admin cannot be deleted, deactivated or erase its account; another one can`. |
| `test/integration/RbacAndSessions.test.ts` | `the start seeded the system roles and the permissions of the modules; a second seed adds nothing`, `a permission of a module installed later goes to the admin role, and a permission taken away is never given back`, `the last super admin: two demotions at the same time leave one`, `the cache of the permissions: another process sees a change when the stamp "permissions" moves`, and `roles:import adds the roles and permissions of a 1.x roles.json once...`. |
| `test/unit/RolesFromModules.test.ts` | A new database gets the same roles and permissions from the modules (no `roles.json`). |
| `test/e2e/OrganizationRoles.e2e.test.ts` | Roles per company: the copy of a template and the reset, roles of its own (levels 11 to 59), `organization.role_manage` (the owner gives it to the admin, who edits only below 60), the escalation attempts (the owner, other admins, a permission it lacks, a permission of the platform), what each person sees (the roles above answer 404), two edits at the same moment, and the switch off. |
| `test/unit/RoleTexts.test.ts`, `test/e2e/RoleTexts.e2e.test.ts` | The roles Tenshi ships in the language of the request; a text written by a person comes the same for everybody; saving without a change does not count; the copy of a company. |

## 7. For interviews

**Q:** What is the difference between authentication and authorization, and where does each live in Tenshi?
**A:** Authentication proves identity (the `auth` module, JWT). Authorization decides what that identity may do (the `roles` module: role, level, permissions with scope). The JWT carries the role code; the permissions are read from the database (with a cache).

**Q:** What is privilege escalation and how do you prevent it?
**A:** It is gaining more power than you were given. Tenshi uses levels (nobody manages a role of their level or higher), a "do not give what you do not have" rule for permissions and scopes, no self-promotion, and only a super admin gives the super admin role. All of it is checked inside the transaction of the change.

**Q:** How do you guarantee there is always one super admin even with two requests at the same time?
**A:** The change runs in a transaction and first runs `SELECT ... FOR UPDATE` on the rows of the active super admins. The second request waits, then sees there is only one left and gets `409`.

**Q:** Why one role per user?
**A:** One role keeps the JWT, the levels, the audit and the rules unambiguous. A mixed set of powers is just another role. The cost is no multiple roles; the extension point is `rolesOf()`.

**Q:** What does the scope `own` do, and why does it answer 403 when the route has no owner field?
**A:** It limits the query to the rows of the caller. If the route cannot say which column is the owner, applying nothing would show everybody's rows, so it fails closed.

## 8. Try it yourself

The rules are pure functions, so the unit test needs no database:

```bash
npx jest test/unit/Rbac.test.ts
```

Observe `nobody gives a permission it does not have, nor a wider scope (anti-escalation)` and `a role with the scope "own" only reads, changes and creates its own rows; a route without an owner field refuses it` in the list of passing tests.

Then, with the app running (`npm run dev`) and the sample super admin of `tenshi-config.json`: create the role `support` as above, give it `document.get_all`, and call `GET /roles/support` to see its permissions. Finally try `PUT /roles/support` with `{ "level": 100 }` as a normal admin: you must get `403`.

---
**Previous:** [Two-factor authentication (2FA)](two-factor.md) · **Next:** [Transactions and concurrency](../core/transactions-and-concurrency.md) · **Index:** [Documentation index](../README.md)
