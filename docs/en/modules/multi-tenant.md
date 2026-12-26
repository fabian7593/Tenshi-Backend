# Multi-tenant (organizations)

> **Modules covered:** `organizations`
> **Level:** advanced  ·  **Reading time:** 19 min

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

A **tenant** is one customer of your app that must never see the data of another one: a company, a school, a team. In Tenshi the tenant is an **organization**. In `single` mode (the default) the app has one organization and works as always. In `multi` mode a user can belong to several organizations, **works inside one at a time**, and every row of a tenant table is filtered by that organization.

The point of the module is that you do **not** add `WHERE tenant_id = ?` by hand in every query: the repository does it, and when it cannot know the organization it **refuses** (it "fails closed").

## 2. A small, complete example

Mode is chosen in `tenshi-config.json` (`TENANCY.MODE`, `"single"` or `"multi"`). The examples below run in `multi`.

**Step 1. Create an organization.** Any user can; the creator becomes its **owner**.

```bash
curl -X POST http://localhost:3000/organization/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "name": "Example Bakery" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": "52a8713a-14e3-41fe-817f-1570202c51af",
    "name": "Example Bakery",
    "status": "active",
    "created_by": "e49b7dad-9e37-408f-a4e0-6e0cdb04c53f",
    "closed_date": null,
    "created_date": "2026-11-30T00:11:18.000Z",
    "updated_date": "2026-11-30T00:11:18.000Z"
  },
  "info": "Organization created: you are its owner (enter it with POST /me/organization)"
}
```

`GET /me/organizations` lists where I belong. `current: false` means no token of mine is working inside it yet:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    { "organization_id": "52a8713a-14e3-41fe-817f-1570202c51af", "name": "Example Bakery",
      "role_code": "org_owner", "role_name": "Company owner", "last_used_at": null, "current": false,
      "status": "active", "suspended_reason": null }
  ],
  "info": "Your organizations"
}
```

Show `role_name` (the name of the role as that company sees it, its own roles included), never `role_code`: a code like
`org_owner` or `CUSTOMER` means nothing to a person. It is `null` only when the role no longer exists.

A company that suspended you is not in the list. To tell a person why they cannot enter, ask with `?on_hold=true`: those companies
come at the end with `on_hold: true` (entering one still answers `403 not_member`).

**Step 2. Enter it.** The answer has **new tokens**; the old ones are closed.

```bash
curl -X POST http://localhost:3000/me/organization \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "organization_id": "52a8713a-14e3-41fe-817f-1570202c51af" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "access_token": "<access-token>",
    "refresh_token": "<refresh-token>",
    "screens_access": ["ORGANIZATIONS", "PRODUCTS"],
    "organization_id": "52a8713a-14e3-41fe-817f-1570202c51af",
    "organization_role": "org_owner"
  },
  "info": "You are working in this organization now: use the new tokens"
}
```

The new access token carries the organization and the role **in it**:

```json
{ "id": "e49b7dad-9e37-408f-a4e0-6e0cdb04c53f", "email": "ownerA@example.com", "role": "CUSTOMER",
  "sid": "8b951cff-8c9e-43d0-900f-737aa811de55",
  "org": "52a8713a-14e3-41fe-817f-1570202c51af", "org_role": "org_owner", "iat": 1795997479, "exp": 1796027479 }
```

`role` is still the role of the platform; `org_role` is the role inside the bakery. The `GET /me/permissions` of this token answers the permissions of `org_owner` (level 70).

**Step 3. The data is isolated.** The test suite declares a small tenant table (`test_tenant_note`, a fixture that only exists in the tests; your own tables are declared as shown in section 3). The owner of the bakery creates a note and **tries to write it for another organization** by sending `tenant_id` in the body:

```bash
curl -X POST http://localhost:3000/test_tenant_note/add ... \
  -d '{ "code": "a1", "title": "Invoice 1", "tenant_id": "<id-of-another-organization>" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 125, "code": "a1", "title": "Invoice 1",
    "tenant_id": "52a8713a-14e3-41fe-817f-1570202c51af",
    "user_id": "e49b7dad-9e37-408f-a4e0-6e0cdb04c53f"
  },
  "info": "Insert Entry Successful"
}
```

The `tenant_id` of the body was **ignored**: the row got the organization of the token. Now the owner of another organization (Globex) asks for that note by its id. It is **not found** (404, never 403, so the answer does not even confirm the row exists), and its own list is empty:

```json
{ "status": { "id": 8, "message": "Not Found", "http_code": 404 }, "data": null, "info": "Entry doesn't exists" }
```

A user who has **not** entered any organization cannot read tenant rows at all:

```json
{ "status": { "id": 9, "message": "Forbidden", "http_code": 403 }, "data": null,
  "info": "These rows belong to an organization: choose one first (POST /me/organization)" }
```

That is `403` with the code `TENANT_REQUIRED`. This is "the tenant filter fails closed".

**Step 4. Invite a person.** The token of the invitation is shown **once**.

```bash
curl -X POST http://localhost:3000/organization_invitation/add ... -d '{ "email": "invitee@example.com" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 242,
    "organization_id": "52a8713a-14e3-41fe-817f-1570202c51af",
    "email": "invitee@example.com",
    "role_code": "CUSTOMER",
    "status": "pending",
    "expires_at": "2026-12-03T00:11:19.000Z",
    "invited_by": "e49b7dad-9e37-408f-a4e0-6e0cdb04c53f",
    "accepted_by": null, "accepted_date": null, "revoked_date": null,
    "created_date": "2026-11-30T00:11:19.000Z",
    "token": "<invitation-token>"
  },
  "info": "Invitation created: share the token now, it is shown only once"
}
```

The invited person (logged in with `invitee@example.com`) calls `POST /organization_invitation/accept` with `{ "token": "..." }` and gets `{ "organization_id": "...", "role_code": "CUSTOMER" }`. Then they enter the organization with `POST /me/organization`. The same token again answers `409 "The invitation was already used"`; a person with another email gets `403 "The invitation is for another email"`.

**Step 5. The last owner cannot leave.** If the only owner tries to remove their own membership (`DELETE /organization_member/delete?id=...`):

```json
{ "status": { "id": 17, "message": "Conflict", "http_code": 409 }, "data": null,
  "info": "This is the last active owner of the organization: give the owner role to another member first (there must always be one)" }
```

And a role the platform did not mark for organizations is refused: `403 "An organization cannot give this role: only the roles marked is_org_assignable by the super admin (GET /roles)"`.

## 3. How it works inside

```mermaid
flowchart LR
    T[JWT with org + org_role] --> M[StartMiddleware<br/>runWithTenant org]
    M --> R[route -> controller -> service]
    R --> G[GenericRepository]
    G -->|tenant entity| F["adds WHERE tenant_id = org"]
    G -->|no org in context| X[TenantRequiredError -> 403]
    G -->|shared entity| P[no filter]
```

**Mode.** `TENANCY.MODE` is a **restart key**: the process fixes the mode when it starts (`fixTenancyModeAtStart`), so a hot reload cannot switch it half way. An unknown value (a typo like `"mutli"`) is refused at start instead of quietly running as `single`. `multi` also needs `MODULES.organizations = true`.

**One schema for both modes.** The module `organizations` is on by default and creates its three tables (`organizations`, `organization_members`, `organization_invitations`) in every installation; the column `tenant_id` of tenant tables always exists (nullable). In `single` mode the routes of the module answer `404`. Moving from `single` to `multi` is therefore only a **data** change.

**Declaring a tenant table.** In your module:

```ts
export const ordersModule = defineModule({
    name: "orders",
    entities: [Order],
    tenantEntities: [Order],          // uses the column "tenant_id"
    // or: tenantEntities: [{ entity: Order, column: "organization_id" }],
    // and say whose a row is, for `tenancy:to-multi --strategy=per-user` (section 3.4):
    // tenantEntities: [{ entity: Order, ownedBy: { userColumn: "user_id" } }],
    // a key that names the account in single mode and the company in multi (like the space of the chat for the
    // customers) is rewritten by the module itself, inside the same move:
    // tenancyMoved: async ({ to, query }) => { /* UPDATE ... */ return rowsMoved; },
});
```

**What `GenericRepository` does** for a tenant entity, in multi mode:
- `findById`, `findAll`, `findByOptions`, `count`, `update`, `logicalRemove`, `remove` and the bulk methods add `column = organization` to the query (to every branch of a list `where`). A row of another organization is "not found": **404, never 403**.
- `add()` writes the organization of the request; whatever the body says is overwritten. `update()` never changes the column.
- `add()`, `update()` and the bulk methods also check the **links to other tenant tables**. An appointment that names the service of another organization is refused with `400`, `invalid_reference`: the same answer as an id that does not exist, so nobody learns which ids the others have. You write nothing for it: the `@ManyToOne` of the entity and `tenantEntities` are enough.
- Without an organization in the context it throws `TenantRequiredError`, which is answered as `403 TENANT_REQUIRED` (never a 500).
- `createQueryBuilder()` is **refused** on a tenant entity (its `where()` would replace the filter). For a custom query use `getRepository()` and add `this.tenantWhere()` yourself.

**The organization of the running code** lives in `AsyncLocalStorage` (`tenshi/tenancy/TenantContext.ts`), like the ambient transaction. `StartMiddleware` sets it from the token for the whole request.
- `runWithTenant(orgId, fn)`: a flow that acts on a given organization (a **webhook** of a payment runs inside the organization of that payment).
- `withoutTenant("reason", fn)`: reaches every organization. It needs a **written reason** and, inside a request, writes the security event `tenant.bypassed` (who and why). Only for system jobs and the platform super admin.
- `requiredTenant()` throws if there is none.

**Roles in an organization.** The `organization_members` row stores `role_code`, a role of the global roles table ([roles guide](roles-and-permissions.md)). Roles are **global templates**; an organization does not define its own. In multi mode the seed creates one more system role, **owner** (`TENANCY.OWNER_ROLE`, `org_owner`, level 70: below the admin, so an owner can never give admin). For a request inside an organization, `res.locals.jwtData.role` holds the **effective** role (the membership's) and `platform_role` the platform one. So permissions, `GET /me/permissions`, levels and audit use the organization role with no change in your routes. The platform **super admin stays global**: to look inside an organization it must enter it with `POST /me/organization` (audited with `platform_admin: true`).

Two rules limit which roles an organization can give: only roles with `is_org_assignable` (client and owner at first, changed only by the super admin), and never a role with a permission that the actor does not have.

**Members and invitations.** Both are tenant tables themselves. A member has a state `active`, `suspended` or `removed`. Removing, suspending or changing the role of a member **ends their sessions in that organization** and moves the version stamp, so it is effective at once in every process. An invitation stores only the **SHA-256** of its token, lives `TENANCY.INVITATION_TTL_HOURS` (72, max 720), is for one email and one use (accepting runs with `FOR UPDATE`).

**Last owner.** Removing, suspending or demoting an owner, or closing or deleting their account, runs `assertKeepsAnActiveOwner`: it locks the rows of the active owners (`SELECT ... FOR UPDATE`) in the same transaction. Two removals at once leave one owner (`409 last_owner`).

**A closed organization is not deleted**: `status = closed`, its data stays, its sessions end and nobody can enter.

**Switching = a new session.** `POST /me/organization` checks the active membership of an active organization, **closes the current session** (`end_reason: organization_switched`) and opens another one with `method: switch`. A token is valid for **one** organization. At login, the user enters the organization used last (`last_used_at`). The refresh keeps the organization of its session.

**Moving from `single` to `multi`** (`tenshi/tenancy/TenancyMigration.ts`):

```bash
npm run tenancy:status
npm run tenancy:to-multi -- --strategy=shared --owner=admin@example.com --name="My company"
# or one organization per customer: npm run tenancy:to-multi -- --strategy=per-user (section 3.4)
# then set TENANCY.MODE to "multi" in the config and restart
```

`to-multi` runs the pending migrations and the seed, asks which strategy (`shared` or `per-user`, section 3.4), shows what it will do, asks you to write `migrate to multi` (or `--confirm="migrate to multi"` in a script), writes a `.sql` **backup** into `backups/`, and in one transaction creates (or reuses) the default organization, fills the empty tenant column of every tenant table, and makes every account a member with its current role (the owner gets `org_owner`). Nothing is deleted, and you can run it again to complete what is missing.

**The billing follows the owner.** In `multi` the owner of a subscription is the organization (`current_owner`, `owner_id`), so in the same transaction `to-multi` moves what a **user** owns to the organization that user **owns**: the current subscription with its changes and periods, the usage counters, the free trial, the redeemed coupons and the credit wallet with its ledger (`owner_type` becomes `organization`, `tenant_id` the organization). `npm run tenancy:to-single` does the opposite (the records of an organization go to its owner; `tenant_id` becomes empty), after the same confirmation and a backup that also covers the billing tables. It is an `UPDATE`: nothing is deleted, and a second run moves nothing more. The command **does not guess**: a user who owns no organization or several, an organization with no active owner or with several, and two sides that already hold the same kind of record (two current subscriptions, wallets or trials, or a usage counter of the same period; they are never merged) keep their records and are printed under "Left as they are" with the reason, for you to decide. See [Product shapes](../PRODUCT-SHAPES.md), section 9.

**Routes** (all answer `404` in `single`): `GET /organization/get_all` (`organization.get_all`), `POST /organization/add` (`organization.create`), `PUT /organization/edit` and `DELETE /organization/delete?id=` (`organization.update`, `organization.close`), `GET /me/organizations`, `POST /me/organization`; members `GET /organization_member/get|get_all`, `POST .../add` (only with `TENANCY.MEMBERS_DIRECT_ADD` on, else `404`: people join by invitation), `PUT .../edit?id=`, `DELETE .../delete?id=`; invitations `GET /organization_invitation/get|get_all`, `POST .../add`, `DELETE .../delete?id=` (revoke), `POST .../accept`.

| Key | Default | What it does |
|-----|---------|--------------|
| `TENANCY.MODE` | `single` | `single` or `multi`. **Restart.** |
| `TENANCY.OWNER_ROLE` | `org_owner` | Code of the owner role. |
| `TENANCY.MEMBER_ROLE` | empty (= `ROLES.CLIENT_ROLE`) | Default role of a new member. |
| `TENANCY.INVITATION_TTL_HOURS` | `72` | Life of an invitation (max 720). |

See [the configuration reference](../CONFIGURATION.md).

**The admin of an organization (2.1).** In `multi` mode the `admin` role is the administrator of **one organization**: level 60 (below the owner, 70, so an owner can give it), `is_org_assignable`, and only permissions of the `organization` scope (see [roles and permissions](roles-and-permissions.md)). It manages members, invitations, roles below it and the billing and settings of its organization; it never sees another organization, the routes of the platform answer it `403`, and it cannot close the organization, transfer it, or demote, remove or suspend the owner. The **owner** has all of that plus closing the organization, transferring it (`POST /organization_member/:id/transfer_ownership`: the member becomes the owner and the previous owner gets `previous_owner_role`, in one transaction) and managing its admins; there is always one owner. `previous_owner_role` is optional: any role the organization can give below the owner; without it the previous owner becomes an admin when the organization can give that role, and a member when it cannot (not every organization has admins). No `org_admin` role is seeded, and the super admin is the only role with `platform` permissions. In `single` mode nothing changes (the admin has level 80 and its permissions).

The admin role follows the mode: `npm run tenancy:to-multi` and `tenancy:to-single` (which now asks for `migrate to single`) change it after a backup and a typed confirmation. Both ask for their typed confirmation, write a backup of the roles first and can run again: the second run changes nothing.

What a module gives to the **members** of a company (`grantMembers`, what `--member-access` writes) also follows the mode: `to-multi` gives it, and `to-single` takes it away, because without companies nothing separates their rows. Run again, `to-multi` does not give back what you took from the role Member.

**A database that is already multi-tenant with the old admin role: `tenancy:repair-roles`.** `tenancy:to-multi` stops on a database that is already `multi`, so before 2.1 there was no way to take the platform permissions (`subscription.*`, for example) from an admin role that kept them. `npm run tenancy:repair-roles` (after the build: `npm run tenancy:repair-roles:prod`) does only that: when the admin role is not as `multi` says (level 60, no permission that reaches the platform), it writes a backup of `roles` and `role_permissions` (`--backup-dir=` to choose where), asks you to type `repair roles` (or `--confirm`), fixes it in one transaction, records it in the audit log and prints what it removed and added. When nothing is wrong it says so and asks nothing, writes nothing. It refuses to run when `TENANCY.MODE` is not `multi` (a database that is still single uses `tenancy:to-multi`). The warning at start names this command. Backup, typed confirmation and a second run that changes nothing are the usual way to run a repair on production data (**industry standard**).


### 3.1 Invitations, closing a company and its numbers

- **One invitation at a time for each email.** Inviting somebody who already has an invitation of the company that can still be accepted answers `409 already_invited`: send that one again, or cancel it. Without this rule a double click would hold two seats and leave two links that work. An expired or canceled invitation does not count.
- **Resend an invitation** (`POST /organization_invitation/:id/resend`, permission `organization.invite`, body `{ send_email? }`). A pending or expired invitation gets a new token (the old link stops working), a new expiry, `resend_count` + 1 and `last_sent_at`. The row is locked (`FOR UPDATE`), the role is checked again with the rules of the person who resends, and `TENANCY.INVITATION_MAX_RESENDS` (default 5) stops abuse. Only the SHA-256 of the token is stored, so the link is shown **once**, in the answer of create or resend (`token`, `accept_url`, `email_sent`), and the email (`organizationInvitationEmail`) is sent in the language of the invited account, then `Accept-Language`, then the server's. `POST /organization_invitation/add` takes `send_email` (default `true`). The status in the list is `pending`, `accepted`, `expired` (computed from `expires_at`) or `canceled`, with `can_resend`, `resend_count` and `last_sent_at`. The event `organization.invitation_resent` is a security event.
- **Close an organization** (`DELETE /organization/delete`, permission `organization.close`, the owner). With a paid period ahead (an active subscription with a recurring or prepaid price, or an assigned plan) the closing is **scheduled for the last paid day**: the recurring charges stop now (`cancel_at_period_end`), everyone keeps working, and the owner can undo it with `POST /organization/close_undo`. Without one (free plan, trial, `past_due`, price 0, lifetime, period already over) it closes at once. `GET /organization/close_preview?id=` shows what would happen and changes nothing. When the day comes the job `tenshi:organization-closings` (every 10 minutes, by due date, safe to repeat) closes it, ends the subscription (no refund), loses the credits that are left (a row `expire` in the ledger) and ends the sessions. **Nothing is ever deleted.** The members get a notice in the app and by email (scheduled, undone, closed). Columns: `organizations.closing_at`, `closing_requested_by`, `closing_subscription_id`.
- **`organization.billing`** has a name and a description in the [five languages](i18n.md) (like every permission of Tenshi), shown by `GET /permissions`.
- **Numbers in the platform list.** `GET /organization/get_all` adds `members_count`, `plan_code`, `plan_name`, `covered_by_agency`, `subscription_status`, `closing_at` and, when the credits module is on, `credit_balance`. A client workspace its agency pays for shows the plan and the seats of the agency, `covered_by_agency: true` and no subscription of its own. They come from three grouped queries per page, never one per row (the hook `enrichPage(rows, entities)` of the adapter; see [Modules and the generator](../core/modules-and-generator.md)).
- **Typed answers.** Every answer of the organization, member and invitation routes, `/me/organizations`, `/me/context` and `/permissions` has a schema in `openapi.json` (see [OpenAPI](openapi-and-generator.md#31-typed-answers-namedschema)).
- **Stable error codes.** Every refusal of these routes carries `data.reason` (for example `invitation_used`, `resend_limit`, `closing_scheduled`, `closing_not_scheduled`): show your own text by code. The `message` is always in English, for developers ([ADR 0022](../adr/0022-english-api-with-stable-codes.md)).

### 3.2 One account, many companies, roles and seats

- **One account with many companies.** Creating a company is an action of the **account**: `POST /organization/add` checks `organization.create` against the **platform** role (never the role inside the company you are in), then `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS` (`403 creation_not_allowed`) and the limit `TENANCY.MAX_OWNED_ORGANIZATIONS` (default 5, `0` = none; `409 organization_limit`). The limit is counted inside a transaction with the row of the user locked, so six requests at once leave exactly the allowed number. `POST /me/organization/leave { organization_id? }` leaves a company (the last owner gets `409 last_owner`; the row stays as `removed`). `GET /me/context` has `organization: null` without a company and `can_create_organization`. **One free trial per owner account** (`PLANS.TRIAL_PER_OWNER_ACCOUNT`, default `true`): a unique index on `billing_trials.owner_account_id` decides the race, so creating more companies never gives more trials.
- **Shapes of SaaS.** `GET /app/capabilities` has `saas { shape, signup_creates_organization, users_can_create_organizations, max_owned_organizations, seats, org_custom_roles, members_direct_add, org_branding, custom_domains, sub_accounts }`, with `shape` = `personal` (`single` mode: one account, no companies), `team` (`multi` mode: people create and join companies) or `agency` (`multi` with `SUB_ACCOUNTS` on: an agency and the workspaces of its clients, section 3.7). The installer asks "What kind of SaaS is it?" (`--shape` `personal`, `team`, `team-solo` or `agency`; `--custom-roles`) and writes the switches; `team-solo` is `team` sold also to one person (a plan with `members` = 1), so the capabilities say `team`. `ORG_BRANDING` is read since 2.1 (section 3.6) and `SUB_ACCOUNTS` since 2.1 (section 3.7). Turning a switch off never deletes data.
- **Roles per company** (`TENANCY.ORG_CUSTOM_ROLES`, off by default): see [Roles and permissions](roles-and-permissions.md), section 3.2. Routes `/organization_role` and the permission `organization.role_manage`.
  - **The permissions a company can give.** The screen that edits a role needs a toggle per permission, so `GET /organization_role/permissions` (needs `organization.role_manage`) lists the permissions a company role can hold: only those of the `organization` scope whose module is on, never a platform one, sorted by `module` and then by `key`. Each item is the same as in `GET /permissions` (`key`, `module`, `name`, `description`, `texts`, `scoped`, `scope`, `is_ui`; `name` and `description` come in the language of `Accept-Language`, one of the [active ones](i18n.md)) plus `can_give`. It reads only, so it also answers when `TENANCY.ORG_CUSTOM_ROLES` is off (but then `add`, `edit`, `reset` and `delete` answer `409 custom_roles_disabled`).
  - **What `can_give` means.** It is the very rule that `add` and `edit` apply when they refuse with `permission_not_held` or `scope_not_held`, so the screen and the server never disagree: `"all"` = you hold it for every row, so you can give it with any scope; `"own"` = you hold it only for your own rows, so you can give it only with scope `own`; `null` = you do not hold it, it cannot be given (draw the toggle disabled and say why).
  - **Which one do I pick?** The toggle of a permission with `can_give: null` is disabled: ask the owner to give you that permission first. If the role already has it, the toggle may still turn it off (taking a permission away is always allowed: only what is added is checked), but not back on. With `"own"`, offer only the "only their own rows" choice. With `"all"`, offer every choice (`scoped: false` permissions have no "own" choice).
- **Two ways to put someone into a company: invite, or add directly** (`TENANCY.MEMBERS_DIRECT_ADD`, **off by default**). The standard way, the one GitHub, Slack, Notion, Linear and Stripe use, is the invitation: the company invites an email (`POST /organization_invitation/add`) and the person accepts, so they agree to join. `POST /organization_member/add { user_id | email, role_code? }` puts an account that **already exists** into the company with no invitation. With the switch **off** that route answers `404` (the same answer as a route that does not exist, for everyone, owner and super admin included, before the body is read or any account is looked up). With it **on** it works as before: same permission (`organization.member_manage`), the same levels, the seats of the plan, a removed member comes back, and the event `organization.member_added` carries `via: "direct"`. The switch is live (no restart) and `GET /app/capabilities` tells the front end in `saas.members_direct_add`.
  - **Why it is off.** Anyone with `organization.member_manage` (the owner and the admin by default) could put **any account of the whole platform** into their company: the person does not agree, their name and email become visible to the other members, and the `404 not_found` of an unknown email against the `200` of a known one tells whether an email has an account (an enumeration). That is acceptable only where the company owns the accounts.
  - **Which one do I pick?** A public SaaS where people sign up on their own (a project tool, a booking app): keep it **off** and invite; support uses "enter as support" and resends or copies the link of the invitation. An internal tool where the company creates and owns the accounts of its staff (an intranet, a back office with single sign-on): turn it **on** (`"MEMBERS_DIRECT_ADD": true` in `TENANCY`, or `--direct-add=true` in `tenshi init`), because nobody needs to accept anything and the company already knows who has an account.
- **Seats** (`TENANCY.SEATS`, default on, needs the module billing): the plan limit `members` counts the **active members plus the pending invitations**. Inviting, adding a member, bringing a suspended one back, sending an expired invitation again and accepting one answer `402` with `data { reason: "seats_limit", metric: "members", limit, used, members, invitations, plan, per_seat, upgrade_available }`. In a plan paid per seat the limit is the number of seats the company bought, and `per_seat: true` tells the screen to offer more seats instead of another plan ([billing 3.12](billing.md#312-per-seat-billing)). The row of the company is locked inside the transaction of each of these, so two invitations at once with one free seat leave only one. An accepted invitation keeps its own seat.
- **What the link of an invitation says before signing in.** `POST /public/invitation` with `{ "token": "..." }` (API key, no JWT: the token is the proof) answers `organization_name`, `agency_name` (the agency that manages it, for a client workspace), `role_name`, `email_hint` (`n***@example.com`: which account to use, without giving the email away), `status` (`pending`, `accepted`, `expired` or `canceled`) and `expires_at`. Your front end uses it to say "You were invited to Café Norte" instead of "You have an invitation", and to stop a person who signed in with another account before they press "Join". A link replaced by a newer one, or of a closed company, answers `404`.
- **The invitations waiting for an account.** `GET /me/invitations` lists the pending, unexpired invitations to the email of the account, in companies that are active and where the account is not a member yet: `id`, `organization_id`, `organization_name`, `role_code`, `role_name`, `invited_by_name` and `expires_at` (never the token). `POST /me/invitations/:id/accept` joins without the token, with the same checks and answer as `POST /organization_invitation/accept` (`409 invitation_used`, `invitation_expired`, `invitation_revoked`, `402 seats_limit`). Both need an account whose email is **proven** (`verified_at` is set by the confirmation link, a social login or a change of email): with `AUTH.REQUIRE_EMAIL_CONFIRMATION` off, anyone could open an account with somebody else's email, so an unproven account sees an empty list and gets `404` (the token of the email still works, because holding it proves the mailbox). The link of the invitation email goes to `/accept-invitation/{token}` (`EMAIL.LINKS.ACCEPT_INVITATION`).
- **More in `GET /me/context`.** `organization.closes_at` is the moment a scheduled closing happens (`null` when none is scheduled), so every member can see the notice without asking `close_preview`. `create_organization_denied` says why `can_create_organization` is `false`, with the codes of `POST /organization/add`: `organization_limit` (the account owns the most it may) or `creation_not_allowed` (the switch, the platform role or `single` mode). `pending_invitations` counts what `GET /me/invitations` would list (`0` with an unproven email and in `single` mode), so a web can point to them from any page, also to someone who already works in a company.
- **Each change of access is told.** A person never finds out by a screen that stopped opening. It goes in the app and by email, in their language, and only to them:
  - Added without an invitation (`MEMBERS_DIRECT_ADD`): `ORGANIZATION_ACCESS_ADDED`. With an invitation there is no notice: they accepted it themselves.
  - Put on pause, or given back: `ORGANIZATION_ACCESS_PAUSED` and `ORGANIZATION_ACCESS_BACK`. When it was the plan that had no room, the notice of the pause is the one of the plan ([3.8](#38-plan-fit-paused-workspaces-the-kind-of-a-company-and-the-console)), and the one of coming back is the same.
  - Taken out: `ORGANIZATION_ACCESS_REMOVED`. Who leaves by themselves gets nothing.
  - The company changes hands (`POST /organization_member/:id/transfer_ownership`): the new owner gets `ORGANIZATION_OWNER_NOW` and the one before `ORGANIZATION_OWNER_BEFORE`, with the name of the other. The second one matters most: if somebody else did it with their session, it is how they find out. Both read what happened to the saved card ([payments](payments.md#36-saved-payment-methods-principal-and-backup)): the one of who leaves is removed, and the new owner gets the last day the plan is paid.
  - A workspace an agency hands over ([3.7](#37-agencies-client-workspaces)): its new owner gets `ORGANIZATION_OWNER_NOW`.
  - Not told: another role in the same company, and who creates a company. The complete list: [which notices does your SaaS send](notifications-and-email.md#which-notices-does-your-saas-send).

### 3.3 The people in the member and invitation lists

- **Name and email in every member row.** `GET /organization_member/get_all` and `GET /organization_member/get` add `first_name`, `last_name` and `email` (the same names as the list of users of the platform), read from `users` with **one join** for the whole page, never a query per row. They are `null` when the account no longer exists (a deleted account). The answers of `add`, `edit`, `delete` and `transfer_ownership` carry them too. Everyone who holds `organization.member_read` sees the name and email of the other members of that organization (it is what GitHub and Slack do); nobody sees people of another organization (`404` for an id of another one, an empty list for a search).
- **Search, order and pages in the server.** `q` looks in `first_name`, `last_name` and `email` (each one on its own: `q=ana` finds the first name or the email, `q=ana rojas` does not join the two fields). `sort` takes `id`, `user_id`, `role_code`, `status`, `last_used_at`, `created_date` and, new, `name` (first name, then last name, in the direction of `order`) and `email`. `page`, `size` and `pagination.total` count what the search leaves. The web never has to download the whole company to search it.
- **Removed members are history.** Without `status`, the list has only the `active` and `suspended` members, and the total and the pages count only them. `?status=removed` lists the removed ones (the row stays when someone is removed, and comes back if the person is added again); `?status=active` and `?status=suspended` filter as before. `GET /organization_member/get?id=` still reads a removed member.
- **Who invited.** `GET /organization_invitation/get_all`, `get` and `delete` add `invited_by_name`: the first and last name of the account in `invited_by` as one text to show, `null` when nobody invited or the account no longer exists. There is no search or order by it. (`GET /me/invitations` already had `invited_by_name`, with the email as a fallback.)
- **The status filter of the invitations is the status you see.** An invitation is `expired` when its date passed, even though nobody changed it. So `?status=pending` lists only the invitations that can still be accepted, and `?status=expired` the ones whose date passed. Example: an invitation sent on Monday that lasts 7 days shows up with `?status=pending` until the next Monday, and with `?status=expired` after that. The adapter of a list can do the same for its own worked-out values (`adjustListQuery`, next to `enrichPage`).
- **For your own lists.** `defineListSpec` accepts `joins` (a table the list may read, `{ person: { table: "users", from: "user_id", skipDeleted: true } }`), columns written `alias.column` in `search`, `filters` and `sort`, and `sortBy` (a sort name for several columns: `{ name: ["person.first_name", "person.last_name"] }`). They work in the lists that run their own query with `applyListQuery` (a TypeORM query builder) or `listSql`; the LEFT JOIN is added once and only with identifiers of the spec. See [OpenAPI and the generator](openapi-and-generator.md) (the convention of the lists) and `MEMBER_LIST` in `tenshi/generics/CoreListSpecs.ts`, which `OrganizationMemberRepository.listWithPeople` runs.

### 3.4 Moving an existing app to multi-tenant

`npm run tenancy:to-multi` has two strategies, and you choose one with `--strategy=` (a terminal asks if you forget; a script stops and names both). To pick, read [Product shapes: Which one do I pick?](../PRODUCT-SHAPES.md#which-one-do-i-pick).

| | `--strategy=shared` | `--strategy=per-user` |
|---|---|---|
| In one line | One organization for everybody | One organization per customer |
| For | An internal app (one team) | A SaaS whose customers each pay for their own plan |
| Organizations | One (the existing one is reused). Its owner is the super admin (`--owner`, `--name`) | One per account that is not the super admin and not yet in an organization; the account is its owner; the name is the first and last name, else the part of the email before the `@` (150 characters at most) |
| Rows without organization | All go to the one organization, except the webhook destinations of the super admin: they stay the platform's and keep receiving the events of every company | Each goes to the organization of the account it belongs to (see `ownedBy` below) |
| Billing | To the organization its user owns | The same: each subscription, wallet, trial, coupons and counters go to the organization of its account |
| The super admin | Owner of the organization | Gets no organization (it operates the platform) |

**Say whose a row is (`ownedBy`).** `per-user` needs to know the account that owns each row. A tenant entity says it in `defineModule`, in one of two ways:

```ts
tenantEntities: [
    // the row has a column with the id of the account
    { entity: Note, ownedBy: { userColumn: "user_id" } },
    // the row follows its parent: a chunk follows its document, the document follows its account
    { entity: RagDocument, ownedBy: { userColumn: "user_id" } },
    { entity: RagChunk, ownedBy: { parent: RagDocument, column: "document_id" } },
    // quota owner column (the user in single, the organization in multi): it follows the organization
    { entity: Upload, ownedBy: { userColumn: "user_id", billingColumn: "owner_id" } },
    // only the rows with this value follow the rule (the vectors of the RAG; other sources are listed)
    { entity: EmbeddingVector, ownedBy: { parent: RagChunk, column: "source_id", onlyWhen: { column: "source", equals: "rag_chunk" } } },
],
```

The modules that come with Tenshi (`ai`, `rag`, `embeddings`, `uploads`) and the modules written by `npm run tenshi generate` already say it. The tables of billing and credits do not need it: the billing move handles them. The organization tables have no rows without an organization.

**Nothing is guessed.**

- A table with rows without organization whose module does not say whose they are **stops the move before anything changes**. The message names the table and says to declare `ownedBy` or to use `--strategy=shared`.
- A row whose account does not exist, is deleted or is the super admin stays without organization. The command lists them (table, how many, some accounts) so you decide.
- If an organization already exists, its members keep it; only the accounts that are not members get their own. Running `per-user` again creates nothing more (it also gives an organization to accounts created since).
- `--owner` and `--name` are only for `shared`; with `per-user` rename the organizations afterwards.

Everything runs in one transaction with the usual backup (plus the tables it fills), on sets of rows (organizations and members in batches of 1 000, one `UPDATE ... JOIN` per table, the billing in chunks of 500 owners), so it holds tens of thousands of accounts. One audit row records the counts. `npm run tenancy:status` prints what each strategy would do before you choose.

### 3.5 The platform console of the companies

The console is what the **platform** (the super admin) does to the companies of an app in `multi` mode: rename one, suspend and reactivate it, and enter it as support. A screen for it is the front end's job; these are the routes and their rules.

- **Rename any company.** `PUT /organization/edit?id=` `{ name }`. Without `id` it renames the active company, as before. With the id of another company only the super admin may; anyone else gets `404 not_found` (the rule of `close_preview`: the answer never says the company exists). The audit event says `via: "platform"`. A closed company cannot be renamed (`409 organization_closed`).
- **Read one company.** `GET /organization/get?id=` answers the row of `get_all` (`members_count`, `plan_code`, `plan_name`, `subscription_status`, `credit_balance` when the credits module is on, `closing_at`, `suspended_at`, `suspended_reason`). The platform (`organization.get_all`) reads any company; everyone else reads only their active company, and any other id (or one that does not exist) is `404 not_found`. `suspended_reason` is shown to the platform and to the owner only.
- **Reach the subscription of any company.** `GET /subscriptions`, `POST /subscriptions` and `PUT /subscriptions/{id}` (module `SUBSCRIPTION`) reach the subscriptions of **every** company when the caller is the super admin, with or without an active company (the way `PUT /organization/edit?id=` does), or a platform role acting outside every company. They are routes of the platform: `subscription.*` has `scope: "platform"`, the admin of a company does not get it, and whoever acts inside a company gets `403` (before, an admin could give itself a plan without paying). The list adds `organization_id`, `organization_name`, `owner` and `plan_name` to each row and takes `?organization_id=` and `?q=` (the name of the company, the name and email of its owner). `POST` takes `{ organization_id, plan_code, current_period_end? }` and gives the plan to **that** company (never to the active one: without `organization_id` it is `400`; an unknown company `404`; a closed one `409 organization_closed`). The events and the audit say `via: "platform"` when the company is not the active one of the super admin, and the security audit writes `tenant.bypassed`. The details are in [billing](billing.md#34-a-downgrade-that-waits-the-card-on-file-and-why-the-owner-cancels).
- **Suspend and reactivate.** `POST /organization/suspend?id=` `{ reason }` (3 to 500 characters, trimmed) and `POST /organization/reactivate?id=`, both with the permission `organization.suspend` (platform scope, granted to no role: only the super admin has it). The status of a company is `active`, `suspended` or `closed`, and `get_all` takes `?status=` with any of them. `409` reasons: `already_suspended`, `not_suspended`, `organization_closed`. Nothing is deleted.
  - **Sessions and doors.** Every session of the company ends. The refresh token of one of those sessions answers `401` with `reason: "organization_suspended"` instead of `invalid_token`, so the web can say why the person was signed out (a session that ended because the company **closed** answers `organization_closed`; any other closed session stays `invalid_token`). `POST /me/organization` into it answers `403 organization_suspended`, and sign-in and refresh never land in it. A token of that company that is still around gets `403 organization_suspended` at the door, except on `/me/context`, `/me/organizations` (and its `/by-domain`), `/me/organization` and support visits. `GET /me/organizations` keeps listing the company with `status: "suspended"`, and `suspended_reason` only for its owner, so a person knows why they cannot enter.
  - **Invitations.** Accepting an invitation to a suspended company answers `409` with `reason: "organization_suspended"`; the pending invitations stay pending and work again after the reactivation.
  - **Billing pauses** (module billing): no renewal, no retry of a failed charge, no dunning email and no expiry while the company is suspended. When it is reactivated the end of the paid period moves forward by the time spent suspended: paid until 2026-12-31, suspended on 12-10 and reactivated on 12-15 means paid until 2027-01-05. A `past_due` subscription stays `past_due` and its dunning goes on from where it stopped. The credits are kept. Without the billing module there is nothing to pause. A closing that was scheduled stays scheduled: the company closes on its day, suspended or not. A subscription that the provider renews by itself (Stripe, PayPal "automatic") is **paused at the provider** when the company is suspended and resumed when it is reactivated (Stripe moves its next charge to the new end of the period; PayPal is ended and the customer pays by hand), and **ended** when the company is closed (see [Payments 3.4](payments.md#34-pause-end-and-change-at-the-provider-and-what-the-front-end-receives)). A provider that fails never stops the suspension, the reactivation or the closing: it is logged and the job tries again.
  - **The owner is told.** The owners get an email and a notice, each one in their language, when the company is suspended, with the reason, and when it is reactivated. Both are audited with the reason and the actor (`organization.suspended`, `organization.reactivated`).
- **Enter as support.** `POST /organization/support_session?id=` `{ reason }` (3 to 500 characters) with the permission `organization.support_access` (platform scope, only the super admin). It answers new tokens like `POST /me/organization`, marked as a **support visit**: the token carries the mode, the end time and the visit id. The company may be `active` or `suspended` (a closed one is `409 organization_closed`). A visit creates **no membership**: no seat, and the person is not in the list of members. Inside, support has the permissions of the owner role.
  - **Mode `read`.** Only `GET` and `HEAD` answer; anything else is `403 support_read_only`, except ending the visit and the `/me/*` routes that switch out.
  - **Mode `write`.** Everything the owner can do except `organization.transfer` and `organization.close` (`403 support_not_allowed`). Every change is audited with `via: "support"` and the visit id.
  - **How a visit ends.** At its end time (`TENANCY.SUPPORT_SESSION_MINUTES`; a request after it is `401 support_visit_ended`, and so is a refresh), with `POST /organization/support_session/end` (new tokens without a company), when the person switches to another company, or when the company is suspended or closed. The super admin holds **one open visit at a time**: starting a new one ends the old one.
  - **What the app shows.** `GET /me/context` has `support: { mode, until, reason, organization_id }` (`null` in a normal session): show a banner. `GET /organization/support_visits` (whoever holds `organization.update` in the active company) lists the visits, newest first and paged: the **name** of who entered (never the email), the reason, the mode and the times. It stays readable while `SUPPORT_ACCESS` is `off`, as a history.
- **Two settings, in the deployment only.** `TENANCY.SUPPORT_ACCESS` (`off`, `read` or `write`, default `read`) and `TENANCY.SUPPORT_SESSION_MINUTES` (default 60, from 5 to 480) live in `tenshi-config.json` or in the environment, and there is **no route and no screen** that changes them. This is on purpose: a stolen super admin account cannot widen its own access. With `off`, `support_session` and its `end` answer `404`, and the visits that are open end at once; if the setting goes down from `write` to `read`, open visits stop writing. `GET /app/capabilities` shows them as `saas.support_access` (`"off"` in single mode) and `saas.support_session_minutes`. `tenshi init` asks for it in `multi` mode (flag `--support-access=off|read|write`).
  - **Which one do I pick?** A public SaaS where the customers are strangers to you: keep `read` (the default); support looks at what the customer sees, and anything that must change is done by the customer or after they agree. A small support team that the customers trust, with the change recorded in the audit: `write`. A contract with strict privacy rules (health, legal, finance) where nobody of the platform may enter: `off`. The decision is in [ADR 0024](../adr/0024-platform-console-and-support-access.md).

### 3.6 Branding and white label

A company can show its own face inside the SaaS. It is a switch of the deployment, `TENANCY.ORG_BRANDING` (`off`, `basic`, `white_label`), and, with the [billing](billing.md) module on, two **features of the plan**: `branding` and `white_label`. It exists only in `multi` mode (in `single` mode the routes answer `404` and the capabilities say `off`).

- **`off` (the default).** Nothing is shown and the routes answer `404` with `reason: "branding_off"`. Every company looks the same.
- **`basic`.** The company has a **logo**, an **accent color**, a **display name** and its name in the emails of its invitations.
- **`white_label`.** Everything of `basic`, plus: hiding "powered by" (`hide_powered_by`), a **slug** (a stable address for its sign-in page, `/o/{slug}/sign-in`, drawn by the front end), a public read of the branding by that slug, and the **sender name** of the emails of the company (the invitations come from "Company name", the address is still yours).

**What applies to a company** is the switch and its plan together:

| Switch | The plan has | Level of the company |
|--------|--------------|----------------------|
| `off` | anything | `none` |
| `basic` | `branding` | `basic` |
| `basic` | neither | `none` |
| `white_label` | `white_label` | `white_label` |
| `white_label` | only `branding` | `basic` |
| `white_label` | neither | `none` |

Without the billing module the switch alone decides. **Lowering the plan never erases what the company saved**: it only stops applying it, and it comes back with the plan. A company on a plan without the feature that tries to save gets `402 feature_not_in_plan` (`data: { feature, plan, upgrade_available }`) so the front end can show an upgrade button. The capabilities are public and cached, so they cannot say what one plan includes: `GET /app/capabilities` has only the mode in `saas.org_branding`; the level and the features of **this** company are in `GET /organization/branding` (`level`, `features`) and what applies is in the field `branding` of `GET /me/context` (`null` when nothing applies).

**Routes** (the company is always the one of the token; no route takes `?id=`, so a platform role without a company gets `403`):

| Route | Who | What |
|-------|-----|------|
| `GET /organization/branding` | `organization.update` | What it saved, what applies now (`level`, `applied`), the plan (`plan`, and `plan_name` to show), the features, `on_accent` and the `limits` for the form. |
| `PUT /organization/branding` | `organization.update` | `{ display_name?, accent_color?, hide_powered_by?, slug? }`. `null` clears a field. `hide_powered_by` and `slug` need `white_label`: `404 white_label_off` when the switch is `basic`, `402 feature_not_in_plan` when the plan lacks the feature. |
| `POST /organization/branding/logo` | `organization.update` | `{ upload_id }`: a finished upload of the person (the [uploads](uploads.md) module must be on, `404 uploads_off` otherwise). |
| `DELETE /organization/branding/logo` | `organization.update` | Removes the logo. |
| `GET /organization/branding/public?slug=` | public (API key, no token) | The branding of a `white_label` company by its slug: `display_name`, `logo_url`, `accent_color`, `hide_powered_by`. Nothing private. A closed company, a missing one, a slug that does not apply and a bad slug all answer the **same** `404`. |
| `GET /organization/branding/logo_file/:file` | public (no key, no token) | The logo as an image, so an `<img>` tag works. |

No new permission was added: whoever may edit the company (`organization.update`, the owner and the admin by default) edits its branding. A role that should edit only the branding is a role a project can add.

**The accent color and the contrast.** The color is `#rrggbb` (a short `#rgb` is expanded and the case is lowered). It must reach a ratio of **3:1** against the light background `#ffffff` and against the dark background `#17131f` (WCAG 2.x, the level AA for non-text, which is what a button or a focus ring needs), and the text on it (black or white, the higher contrast, like `ON_ACCENT auto`) must reach **4.5:1**. If not, `400 low_contrast` with `data.details` by theme (`too_light` or `too_dark`) so the form can say which one failed. A single accent that has to work on both themes is a mid tone; a very light or very dark color is refused. The answer of `GET` has `on_accent` (the text color to use and its ratio).

**The slug.** 3 to 40 characters, `a-z`, `0-9` and single hyphens inside, not a reserved word (`admin`, `api`, `app`, `www`, `login`...). A company gets one when it is created (from its name; when that is taken, too short or reserved, with the first characters of its id added, so it never collides), and companies that already exist get one in the migration, the oldest first. It is **unique** and **stable**: renaming the company does not change it. When a company changes its slug, the old one is held for **90 days**: no *other* company can take it (an old link must not open somebody else's page), the same company may take it back. `409 slug_taken` (in use) and `409 slug_retired` (`data.available_at`) say why. A closed company keeps its slug for good and its public read is `404`.

**The logo.** The person uploads the image with the [uploads](uploads.md) module (tus) and sends its `upload_id`; Tenshi checks that the upload is finished, belongs to that person in the active company and is a real image **by its bytes** (the content type that came with it is never trusted): PNG, JPEG or WebP (no SVG: it can carry scripts), at most 512 KB and from 64 to 2048 pixels per side. It is **copied** to its own place with a random name, so the public address (`/organization/branding/logo_file/<random>.png`) shows no company id and the logo does not disappear if the upload is deleted. When a logo is replaced or removed, its old file is deleted from the storage right after the change is saved (and a new file whose save failed is deleted too), so the storage keeps no orphans; if the storage refuses, the request still succeeds and an ERROR log gives the key to delete it by hand. Is it standard? Yes: deleting the file once nothing points to it is what most apps do with avatars and logos.

**The emails.** The invitation email names the company with its display name (with `basic` or more). In a workspace that wears the brand of its agency it names **the company the person will enter** and says where it is: "Sam invited you to join North Café on Horizon Agency". With `white_label` it also comes from "that name" (the sender name is cleaned like any other, see [notifications and email](notifications-and-email.md)). Receipts, security emails and the notices of the platform keep the platform's name: they are the SaaS's, not the company's.

**Which one do I choose?** `off` is for a SaaS whose companies are teams that never see each other: nothing to configure. `basic` is for any SaaS where a customer wants to see its own logo and color: it is cheap to build, it costs nothing in trust and most B2B tools offer it on the middle plan. `white_label` is for agencies and resellers whose customers must not see your brand: it is a **premium** feature (it removes your advertising and gives each company an address), so tie it to a plan. Is it standard? Yes: logo and color in the plans of the middle tier, and "remove the vendor's brand" with its own address in the top tier or as an add-on, is how most B2B SaaS (support desks, form builders, scheduling tools) sell it. The 3:1 and 4.5:1 ratios are the WCAG 2.x ones, the same a design system uses. The decision and its alternatives are in [ADR 0029](../adr/0029-company-branding-slug-and-contrast.md).

| Mode | The company can | Public page by slug | Sender name | Plan features | When |
|------|-----------------|---------------------|-------------|---------------|------|
| `off` | nothing | no | the platform's | none | the customers are teams of one SaaS |
| `basic` | logo, color, display name | no | the platform's | `branding` | customers want their own look |
| `white_label` | the same, hide "powered by", a slug | yes | the company's | `branding` + `white_label` | agencies and resellers |

Tests: `test/unit/BrandingRules.test.ts` (contrast, slug, image), `test/integration/OrganizationBranding.test.ts` (migration, backfill, unique slug) and `test/e2e/OrganizationBranding.e2e.test.ts` (the routes in the three modes).

A company with white label can also open the whole app on a domain of its own: [3.9](#39-custom-domain).

### 3.7 Agencies: client workspaces

An **agency** is a company that gives each of its clients a **workspace**: a company of its own, under the agency. It is the switch `TENANCY.SUB_ACCOUNTS` (`false` by default; `multi` mode only) with a second switch, `TENANCY.SUB_ACCOUNT_BILLING` (`parent` or `each`, see "Which one do I choose?" below). With the switch off **nothing exists**: every route of this section answers `404` with `reason: "sub_accounts_off"` (before the permission is checked, so nobody learns anything), the context says `standard` and no row changes.

**The structure.** A workspace is a normal company (`organizations`) with `parent_id` set to the agency. **One level only**: a workspace has no children, and an agency is never a child. Inside a workspace the agency routes answer `404 not_found`, as if they did not exist. Each workspace is its own tenant: its rows, members, roles, invitations, subscription counters and audit are its own. The agency owns the workspaces it creates (`created_by`), but a new workspace starts with **no members and no owner**: its people come from the rules below or from the client.

**Team access: rules that are resolved, never copied.** The agency writes **rules**: *the agency role R gets the role W inside the workspaces*, with a **scope**: `all` (every workspace of the agency) or `assigned` (only the workspaces where the person is assigned; assignments are per person and workspace). When a person enters a workspace, the backend works the role out from three facts: the person is an **active member of the agency** with role R, a rule R→W exists, and the scope reaches this workspace. **Nothing is written to `organization_members`.** So there is nothing to clean up: when a rule, an assignment or the agency membership goes, the access goes (taking a person out of the agency also ends their assignments, so coming back one day opens no client by itself), and the sessions of that person inside the workspaces **end at once** (the token answers `401`). A direct membership in the workspace, if there is one, wins.

- **Anti-escalation.** A rule is written by someone who may give that role: the agency role R must be below the author's level (the owner may map the owner role); W must be a role of the platform's list that a company may give (`is_org_assignable`), **never owner or super admin**, strictly below the author's level, and with no permission the author lacks. A rule with scope `all` needs `organization.client_manage` with scope `all`. Refused with `403 forbidden_level` or the usual role errors. An assignment cannot be made to yourself nor to a person of a higher level.
- **Entering a workspace** is the usual switch of the active company (`POST /me/organization`) and it is **audited** (`organization.client_entered`, a security event). A person without access gets `403 not_member`. `GET /me/context` then says `organization.kind: "client"` and `agency_access: { agency_id, agency_name, agency_role }`.
- **Removing a person from the agency** (or changing their role, or when they leave) ends their access to every workspace at once, in the same operation.

**The people of the client.** A workspace can invite its own people like any company. They **never see the agency**, other clients or the agency's people: not in the members list, the invitations, the context, `/me/organizations` or any agency route (`404`). `/audit` is a platform permission, so a client role gets `403`. A role given on the client side never touches an agency person: an agency person has no direct row in a workspace (adding one answers `404 not_found`, accepting an invitation answers `409 agency_member`; a row that was there before is hidden, and changing or removing it answers `404`).

**Hardening (security review).** A person of the agency enters **only through the rules**, even when a direct row of theirs exists in the workspace (for example one made before they joined the agency): that row is ignored and hidden **while the agency owns the workspace**, and the **transfer marks it removed** (soft, audited as `organization.member_removed`, `via: "agency_transfer"`). **After the transfer every direct row is the client's decision**: the rule "an agency person is hidden" stops there, so an agency that adds the client's owner to the agency and suspends them there cannot hide the owner's own row or lock them out of their company. After a transfer the role the agency gets is the role of the rule **only if it is the collaborator role itself or gives nothing more than it**: a level not above the collaborator's and no permission the collaborator role lacks (with the same or a wider scope); otherwise it is the collaborator role (a higher level with fewer permissions would still let the person manage people the collaborator role could not). Every `POST /auth/refresh_token` resolves the access to the company **again**: no access left means `401 invalid_token` and a changed role is the current one, so any failure of the revocation lasts at most the life of an access token. The refresh also **updates** `user_sessions.via_agency_id` when the way in changed (a person who entered directly and later joined the agency), so a later revocation finds the session. The **login never enters a client workspace through the agency**: it skips the hidden direct rows of an agency person and starts in the first company that counts (a workspace is entered through the agency only by switching company). The switch of company locks, **inside** the transaction that creates the session, every row the access depends on, **always in the same order** (the company, its agency, the person's membership in the company, their membership in the agency, the rules, the assignments; the same order the transfer and the revocations use) and **before** the row of the session it replaces; every read is a locking read, so none of them creates the snapshot of the transaction and a removal that was committed while the switch waited is seen (a revocation cannot slip in between, and two transactions never wait for each other in a circle). The switch is also in line with suspending or closing the company, and a conflict of the engine (deadlock, lock timeout or MariaDB error 1020 "record has changed since last read") is tried again. A session that came through an agency is marked (`user_sessions.via_agency_id`, migration `SessionViaAgency`, in the folder of the auth module, with the index of the migration `SessionViaAgencyIndex`): removing the access ends exactly those sessions, with the switch on or off, and never the session of a person who left the agency and is a member of the client in their own right. The people of the client do not see who of the agency invited or added someone: `invited_by`, `invited_by_name` and `added_by` show `null` when the author is of the agency, and a workspace made by an agency has `created_by: null` (the owner of a workspace is `parent_id`).

**Not hidden on purpose.** Inside a client workspace the agency routes answer `404` where an agency answers `200`: a person can tell that the company is a client workspace. What the isolation protects is **who the agency is** and who its people are, not the fact that the company is a workspace.

**Ownership and transfer.** The agency owns what it creates. To hand a workspace over, the agency owner calls `POST /organization/clients/{id}/transfer` with `{ email, confirm }` (or `{ user_id, confirm }`, the same two ways as `POST /organization_member/add`): `confirm` is the **exact name** of the workspace, written by the person (a wrong one is `400`). The new owner must **already be an active, direct member of the workspace** (invite them first, from inside the workspace: nobody becomes an owner without having accepted anything, and the agency does not need to know an id; it is what GitHub and Atlassian do). If the account is not a member, is not active, or the email has **no account**, the answer is **the same** `400` on the field that was sent (`email` or `user_id`, `reason: "not_a_member"`): it never tells which accounts exist. A person of the agency is `400` with `reason: "agency_member"`. The membership of that person **becomes the owner's** (no row is made, and their sessions in the workspace end so they enter with the new role; `organization.client_transferred` is audited, and they get the notice `ORGANIZATION_OWNER_NOW`). The new owner counts as one more company against `TENANCY.MAX_OWNED_ORGANIZATIONS`: if they own the most already, `409 organization_limit` and nothing changes (the platform super admin has no limit; the same limit applies to `POST /organization_member/{id}/transfer_ownership`, so "an account owns at most N companies" holds every way a company gets an owner). Nothing of the client is deleted; the cards the people of the agency saved in the workspace are removed and never charged again ([payments](payments.md#36-saved-payment-methods-principal-and-backup)). The agency has **no access from that moment**, and the client chooses, with `organization.transfer` (its owner):

| Route (inside the workspace) | What |
|------------------------------|------|
| `GET /organization/agency_access` | The agency's name and the state: `pending` (nothing decided) or `collaborator` with `collaborator_role`. `404` when the workspace has no agency. |
| `PUT /organization/agency_access` `{ role_code }` | **The agency stays** as a collaborator. Its people get the **lower** of the rule's role and `role_code` (never owner). |
| `DELETE /organization/agency_access` | **The agency leaves**: `parent_id` becomes `null`, the workspace is independent for good, and the agency's assignments end. |

After a transfer the workspace is no longer covered by the agency's subscription, does not count against `client_workspaces`, does not inherit the agency's brand and has the trial rules of any company. The agency still lists it (`transferred: true`).

**Billing.** See [billing 3.9](billing.md#39-agencies-who-pays-for-each-client). In short: with `parent` one subscription (the agency's) covers N workspaces, each with its **own limits**; with `each` every workspace pays for itself.

**Brand.** With `ORG_BRANDING: "white_label"` and the plan features of the agency, its brand (display name, accent, "powered by", logo) covers its workspaces. It is **resolved when read**: a workspace never copies the agency's logo key. The workspace's own logo wins if it has one. The public `logo_file` route keeps serving the agency's logo. A transferred workspace does not inherit.

**The overview.** `GET /organization/clients/overview?page=&size=` is read only and paginated: one item per workspace (status, members used and limit, plan, whether the agency covers it, subscription status) and totals (clients, members, by status, by plan). In `totals.by_status` each workspace counts once, as `active`, `paused`, `suspended` or `closed`: a paused one is not an active one. It only counts the agency's own children.

**Routes.** A permission is always the one of the company of the token.

| Route | Permission | What |
|-------|------------|------|
| `GET /organization/clients` | `organization.client_read` | The agency's workspaces. |
| `POST /organization/clients` | `organization.client_manage` | `{ name }`: creates a workspace (`402 client_workspaces_limit` when the plan is full, see billing). |
| `GET /organization/clients/overview` | `organization.client_read` | The paginated overview. |
| `GET`, `PUT`, `DELETE /organization/agency_rules` | read / `client_manage` | The rules. `PUT { agency_role, client_role, scope? }` (`assigned` by default); `DELETE ?agency_role=`. |
| `GET`, `POST`, `DELETE /organization/clients/{id}/assignments` | read / `client_manage` | Who is assigned to a workspace. `POST { user_id }`; `DELETE ?user_id=`. |
| `GET /organization/clients/{id}/possible_owners` | `organization.client_transfer` | The people the workspace can be handed over to: its active members who are not of the agency (what the screen offers in a list). |
| `POST /organization/clients/{id}/transfer` | `organization.client_transfer` | `{ email \| user_id, confirm }`: hands the workspace over to one of its members (above). |
| `POST /organization/clients/{id}/pause`, `/resume` | `organization.client_manage` | Pause or resume a workspace (section 3.8). |
| `GET /me/client_workspaces` | none (each person's own) | The workspaces the person may enter, with the role they would get (and `paused`). |
| `GET`, `PUT`, `DELETE /organization/agency_access` | `organization.transfer` | The client decides about the agency (above). |

The admin and the owner get `client_read` and `client_manage`; only the owner gets `client_transfer`. The errors: `404 sub_accounts_off`, `404 not_found`, `402 client_workspaces_limit` (`data: { limit, used, plan, upgrade_available, metric }`), `409 agency_member` (accepting an invitation), `409 client_already_transferred`, `409 client_not_transferred`, `409 covered_by_agency`, `403 forbidden_level`, `403 not_member`. The transfer adds `400 not_a_member` (the new owner is not an active member, or the email has no account: one answer for both), `400 agency_member` (the new owner is of the agency) and `409 organization_limit` (the new owner owns `MAX_OWNED_ORGANIZATIONS` already):

| Transfer answer | `data.errors` | When |
|-----------------|---------------|------|
| `400` | `[{ field: "email" \| "user_id", code: "invalid", params: { reason: "not_a_member" } }]` | Not a member, not active, or no such account. Invite them first. |
| `400` | `[{ field, code: "invalid", params: { reason: "agency_member" } }]` | A person of the agency cannot own the client's workspace. |
| `409` | `{ reason: "organization_limit" }` | The new owner owns the most companies already. |

**An example from start to end.** A design agency (its owner, an admin and a member) has a client bakery:

```text
Owner  POST /organization/clients { "name": "Example Bakery" }        -> workspace W1, no members
Owner  PUT  /organization/agency_rules { "agency_role": "owner",  "client_role": "admin",  "scope": "all" }
Admin  PUT  /organization/agency_rules { "agency_role": "member", "client_role": "member", "scope": "assigned" }
Member POST /me/organization { "organization_id": "W1" }              -> 403 not_member (not assigned)
Admin  POST /organization/clients/W1/assignments { "user_id": "<member>" } -> the member may enter as member
Member POST /me/organization { "organization_id": "W1" }              -> 200, organization_role "member"
Owner  DELETE /organization_member/delete?id=<member-in-agency>      -> the member's token in W1 answers 401 at once
Owner  POST /me/organization { "organization_id": "W1" }              -> the owner enters the workspace (owner -> admin)
Owner  POST /organization_invitation/add { "email": "baker@example.com" }   -> the baker is invited to W1
Baker  POST /organization_invitation/accept { "token": "..." }        -> the baker is a member of W1
Owner  POST /organization/clients/W1/transfer { "email": "baker@example.com", "confirm": "Example Bakery" }   -> the baker is the owner
Baker  PUT  /organization/agency_access { "role_code": "member" }     -> the agency stays, as a member
```

**Which one do I choose? `parent` or `each`?**

| | `parent` (recommended) | `each` |
|---|---|---|
| Who pays | The agency, one subscription | Each workspace, its own |
| The plan limits | Per workspace (members, quotas), taken from the agency's plan | Per workspace, from its own plan |
| How many workspaces | The plan limit `client_workspaces` of the agency | The same limit of the agency's plan: it counts the workspaces the agency owns, whoever pays for them |
| The AI credits | The wallet of the agency (`TENANCY.SUB_ACCOUNT_CREDITS: "shared"`), or one of each client (`"own"`): see [credits](credits.md#the-clients-of-an-agency) | Each workspace, its own |
| Good for | Agencies that resell and pay one bill | Marketplaces and platforms where the client is the customer |
| Transfer | The workspace leaves the agency's plan | Nothing changes in the billing |

It is a **standard** model: it is how the main SaaS tools with client workspaces work (one parent account that pays for many child workspaces, or each one with its own subscription). The mode is **fixed when a workspace is created** (`organizations.billing_mode`): changing the switch applies only to the workspaces made afterwards. If you do not know which one, take `parent`: it is the default, and the agency can always hand a workspace over to a client who then pays for it.

Why it was built this way: [ADR 0030](../adr/0030-agency-access-is-resolved-not-copied.md). Tests: `test/e2e/OrganizationAgency.e2e.test.ts` (one test per isolation case), `test/integration/OrganizationAgency.test.ts` (migration) and `test/unit/AgencyAccess.test.ts` (the role resolution).

### 3.8 Plan fit, paused workspaces, the kind of a company and the console

**When the plan shrinks.** A voluntary move to a plan that does not fit answers `409 plan_over_limit`; a cancel, an expiry or a change by the platform never fails, and what does not fit is paused (invitations canceled, the last members who joined suspended, the newest client workspaces paused). The rules, the order and the routes `GET /me/subscription/fit` and `quote.over` are in [billing 3.10](billing.md#310-when-what-you-have-does-not-fit-the-plan); the decision is [ADR 0031](../adr/0031-plan-fit-block-voluntary-downgrade-pause-on-cancel.md).

**Why a member is suspended.** A member row has `suspended_reason`: `"plan_limit"` when the plan of the company shrank (it comes back by itself when the plan grows), `null` when a person suspended them or they are not suspended. Changing the state by hand (`PUT /organization_member/edit`) clears it: from then on the plan never brings that member back by itself.

**A paused client workspace.** `paused: true` with `paused_reason` `"plan_limit"` (the plan of the agency shrank) or `"manual"` (someone of the agency paused it). While paused:

- nobody enters: switching into it answers `409 workspace_paused` (the agency team and the people of the client alike), the login never lands in it, and every session that was inside ends (a refresh answers `401 workspace_paused`);
- it does not count against `client_workspaces`, and its data, members and rules stay as they were;
- the agency can still hand it over (that resumes it: the client gets an active company) or close it from the agency with `DELETE /organization/delete?id=` (the only workspace without an owner that the agency may close from outside, so a paused one does not stay forever);
- `GET /organization/clients`, the overview (`totals.paused`) and `GET /me/client_workspaces` show `paused`.

`POST /organization/clients/{id}/pause` and `/resume` (`organization.client_manage`, and a rule or the ownership that reaches the workspace) are how an agency chooses which ones stay. Resume needs room in the plan: `402 client_workspaces_limit` otherwise. A manual pause never comes back by itself. The audit writes `organization.client_paused` and `organization.client_resumed` with `via`.

**The default rule of the owners (`TENANCY.AGENCY_OWNER_ACCESS`).** Before 2.1 an agency was born with no rules, so not even its owner entered its first workspace until someone wrote one. Now, with `"all"` (the default), the **first** workspace of an agency that has no rules adds one: *the owner role enters every workspace as the admin role* (`ROLES.ADMIN_ROLE`), written by the system (`via: "system_default"` in the audit). It is a normal rule: the agency edits or deletes it. An agency that has (or had) rules, and every later workspace, are never touched. `"none"` keeps the old behavior. Is it the standard? Yes: GoHighLevel lets the agency owner reach every sub-account by default. See [CONFIGURATION](../CONFIGURATION.md).

**The kind of each company.** `GET /me/organizations` adds `kind`, `agency` and `paused` to each company, worked out in one place (`OrganizationKinds.ts`) that `GET /me/context` (`organization.kind`) and the console use too:

| `kind` | When | `agency` |
|---|---|---|
| `agency` | A company that owns a client workspace (not handed over, not closed; a paused one counts) or whose plan allows client workspaces | `null` |
| `client` | A workspace its agency still owns, **for a person who enters it through the agency** | `{ id, name }` of the agency |
| `standard` | Everything else, including a handed-over workspace and a workspace the agency owns **for the client's own people** (they never learn there is an agency, ADR 0030) | `null` |

`agency_access` of `GET /me/context` is the other half: the role of the person in the agency when they entered through it (`null` otherwise). With the switch off everything is `standard`. **For the web:** if any company of the person is `kind: "agency"`, call `GET /me/client_workspaces` and show the client workspaces the person can enter from any company; switching into one is `POST /me/organization`.

**The platform console of the companies.** `GET /organization/get_all` (`organization.get_all`, the platform only) now runs its own query and adds to each row:

- `owner` (`{ id, name, email }` of the **oldest active owner**, `null` when there is none, like a client workspace its agency still owns) and `owners_count`;
- `kind`, `agency` and `paused`, as the platform sees them (what each company really is);
- the filter `?kind=agency|client|standard` (an unknown value is ignored, with a `Warning` header) and `?q=`, which now searches the name **and the email of the active owners**. Without `?sort=` the newest first.

`GET /organization/get?id=` has the same fields (a person who reads their own company sees the kind they see in `/me/organizations`). **The members of any company:** `GET /organization/console/{id}/members?q=&status=&page=&size=` (`organization.get_all`): name, email, role (`role_code` and the `role_name` that company sees), `status`, `suspended_reason` and `joined_at`, the oldest first; without `status` the active and suspended ones, `q` searches the first name, the last name and the email; `404` for an id that does not exist. Nobody inside a company reaches these routes (`403`), not even the owner of an agency. `GET /subscriptions?organization_id=` (section 3.5) gives the subscription of any company.

Tests: `test/e2e/PlanFit.e2e.test.ts` (the pause and its doors, the swap, the transfer of a paused workspace, the kind for the agency and for the client, the default rule with `"all"` and `"none"`, the console and its isolation) and `test/unit/PlanFit.test.ts`.

### 3.9 Custom domain

**In one sentence:** a company opens your whole app at an address of its own, `app.agency.com`, with its logo and its colors, and its people never see yours.

**An example.** You sell a SaaS at `app.mysaas.com`. An agency buys your top plan, writes `app.agency.com` in its brand page, copies two records to the place where it bought its domain, and presses "Verify". From then on its clients sign in at `https://app.agency.com`, see the logo of the agency and no "powered by", and the invitations it sends open there too.

**What the customer does**, once, in about five minutes plus the time the DNS takes (minutes, sometimes hours):

1. Writes its domain. It must be a **subdomain** (`app.agency.com`, `portal.agency.com`), not the main one (`agency.com`).
2. Creates the **two records** that the app shows, where it manages its domain (Cloudflare, GoDaddy, Namecheap...):

   | Type | Name | Value | What it is for |
   |------|------|-------|----------------|
   | `CNAME` | `app.agency.com` | `domains.mysaas.com` | It brings the visits to your app. |
   | `TXT` | `_tenshi-verify.app.agency.com` | a long code | It proves that the domain is theirs. |

3. Presses "Verify". If a record is missing or has another value, the app says which one and what it found.

**What is possible and what is not:**

| Possible | Not possible (and why) |
|----------|------------------------|
| The whole app on their domain, with their logo, color and name | **The main domain** (`agency.com`): a CNAME is not allowed there by the rules of the DNS. They can redirect `agency.com` to `app.agency.com` at their provider. |
| No "powered by" (`hide_powered_by`) | **Sending email from their domain**: it needs SPF and DKIM records for each customer at your email provider. The sender **name** is theirs; the address is still yours. |
| The links of their invitations on their domain | **A domain for the API**: the API has one address. Only the app (the front end) changes its name. |
| The same people, plans and permissions as always | **One session for two domains**: a browser keeps the session of each address apart. Who signed in at `app.mysaas.com` signs in again at `app.agency.com`. |
| A client workspace of an agency without a domain of its own uses the one of its agency for its invitations | **The sign-in with Google, Apple...** comes back to your main domain (`OAUTH.FRONTEND_REDIRECT_URL`): those providers only accept addresses registered before. |
| A payment made at their domain comes back to their domain (`return_host`, below) | **The renewals and the notices of billing** keep your main domain: nobody is in front of a screen when they are sent. |

The emails of the account (confirm it, recover the password) keep your main domain: the account belongs to the person, and may be in several companies.

**How you turn it on:**

1. `TENANCY.ORG_BRANDING: "white_label"`, `TENANCY.CUSTOM_DOMAINS: true` and `TENANCY.CUSTOM_DOMAIN_TARGET: "domains.mysaas.com"` (the name your customers point to: create it in **your** DNS, pointing to the server of your front end). The server does not start when one of them is missing or wrong, and says which.
2. Add the feature `custom_domain` to the plans that include it (next to `white_label`). Without it: `402 feature_not_in_plan`. Without the billing module the switch alone decides.
3. Prepare HTTPS, the next point.

**HTTPS: which one do I choose?** Every domain needs its certificate (the padlock). Tenshi does not issue it: whatever stands in front of your app does, and it **asks Tenshi first**, so nobody can make you ask for certificates of names that are not of a customer. There are three usual ways:

| | Caddy | Cloudflare for SaaS | Vercel |
|---|---|---|---|
| What it is | A free web server that gets the certificates by itself (Let's Encrypt) the first time somebody opens each domain | The network of Cloudflare in front of your app, with "custom hostnames" | The hosting of your front end, which adds domains to your project |
| Cost | Free | A number of domains free, then a price for each one (check their page) | Included in the plans, with a limit (check their page) |
| What you write | One file of 20 lines ([deployment](../DEPLOYMENT.md#custom-domains-of-your-customers)) | A call to its API for each domain | A call to its API for each domain |
| Choose it when | You have a server of your own (a VPS, Docker). **The simplest one to begin** | You already use Cloudflare, or need protection from attacks and speed in many countries | Your front end is already on Vercel |

With Caddy there is nothing else to do. With Cloudflare or Vercel, your code listens to three events and calls their API: `organization.domain_verified` (add the domain), `organization.domain_failed`, and `organization.updated` with the change `branding.custom_domain` (the customer changed it or left: remove the old one).

**Is it standard?** Yes. A subdomain with a CNAME plus a TXT record that proves who owns it is how Vercel, Shopify, Cloudflare for SaaS, HighLevel and most white label products do it, and a certificate on demand is how the small and middle ones give HTTPS. The decision and its alternatives are in [ADR 0032](../adr/0032-custom-domains-cname-txt-and-tls-outside.md).

#### The states, and what happens when something breaks

| `status` | What it means | Does it open the app? |
|----------|---------------|-----------------------|
| `pending` | Saved, waiting for its TXT record | No |
| `verified` | Proved | Yes, while the switch, the plan and the company allow it (`applied`) |
| `failed` | It was proved, and the record was missing for **3 days in a row** | No |

- **The daily check.** The job `tenshi:custom-domains` (04:40) looks for the TXT record of every domain that was proved once. Three days in a row without it turn the domain off (`failed`): somebody else may own that domain now. A DNS that does not answer never counts, so a failure of the network does not turn anybody off. When the record is back, the next check turns the domain on by itself.
- **The notices.** The owner and the admins are told in the app and by email, in their language, when it stops (`CUSTOM_DOMAIN_FAILED`, with the record to put back) and when it works again (`CUSTOM_DOMAIN_RECOVERED`). Nobody is told about a domain that was not in use (a lower plan).
- **A lower plan or a switch off erases nothing.** The domain stays saved and stops applying (`applied: false`); it works again when the plan or the switch is back. Removing it is always possible, with any plan.
- **Two companies want the same domain.** Who controls the DNS wins. If the other company already proved it: `409 domain_taken`. If it only wrote it, the `409` brings in `data.records` your own TXT record: create it, send the domain again, and it is yours, already verified. So nobody can hold a domain that is not theirs.
- **The code of the TXT record belongs to the company** and does not change: removing the domain and adding it again needs no new record.

#### The routes

| Route | Who | What |
|-------|-----|------|
| `PUT /organization/branding/domain` | `organization.update` | `{ domain }`. Saves it as `pending` and answers the branding with the two records. `400` with the reason in `errors[0].params.reason` (`root_domain`, `own_domain`, `reserved_name`, `ip_address`). |
| `POST /organization/branding/domain/verify` | `organization.update` | No body. Asks the DNS now: `{ verified, custom_domain, check }`, where `check.txt` and `check.cname` say `ok`, `missing`, `different` (with what was `found`) or `unavailable`. Only the TXT decides: the CNAME is hidden when the customer's DNS uses a proxy. |
| `DELETE /organization/branding/domain` | `organization.update` | Removes it. |
| `GET /organization/branding` | `organization.update` | Adds `custom_domain`: `enabled`, `included`, `domain`, `status`, `applied`, `url`, `target`, `records`, `verified_at`, `checked_at`, `failed_checks`. |
| `GET /public/branding/by-domain?host=` | public (API key, no token) | What your front end asks when a visit arrives at a host that is not its own: the same as by slug, plus the `slug` and `organization_id`. The id is for the **server** of your front end: do not print it in a public page. The read by slug never says it. |
| `GET /me/organizations/by-domain?host=` | any signed person | What your front end asks after the sign-in at a custom domain: "which of my companies open here?" The rows of `GET /me/organizations` (same fields, same values) of the company of the domain **and** of the client workspaces its brand covers now. `[]` when the person has none there: your web says so and sends them to the main domain. The same `404 not_found` as the public read when the host opens no company. `Cache-Control: private, no-store`. |
| `GET /public/tls/allowed?domain=` | public (API key, no token) | `200` when a certificate may be issued, `404` when not. |

With the switch off the first three answer `404 custom_domains_off`. The two public ones answer the **same** `404` for a domain that nobody has, is pending or failed, or whose company is closed, suspended, paused or on a plan without it: a stranger learns nothing. They say `Cache-Control: public, max-age=30`, so your front end may keep the answer for 30 seconds. `GET /app/capabilities` has `saas.custom_domains`.

**Example: the client of an agency signs in at the domain of the agency.** A member of a bakery, a client workspace of an agency, opens `app.agency.com`. Your web asks `GET /me/organizations/by-domain?host=app.agency.com` and gets one row: Bakery, with `kind: "standard"` and `agency: null`, as always. It lets them in, and nothing in the answer says that it is their agency. If the agency hands the bakery over, the same question answers `[]` from that moment. The people of the agency see the agency in this list; the workspaces they enter are in `GET /me/client_workspaces`.

#### A payment comes back to the domain where it was made

The page where the customer pays (Stripe, PayPal, Tilopay) is not yours: at the end it sends the browser to an address that Tenshi gave. By default it is `PAYMENTS.RETURN_URL`, on your main domain, where somebody who signed in at `app.agency.com` has no session. So your web says where the person is:

```
POST /me/subscription
{ "plan_code": "pro", "provider": "stripe", "flow": "redirect", "return_host": "app.agency.com" }

Paid     -> https://app.agency.com/billing/return?payment=PAY-7KQ2M9XWAB
Canceled -> https://app.agency.com/billing/plans?canceled=1&payment=PAY-7KQ2M9XWAB
```

- **It is optional**, and goes in the body of every route that may open the page of a provider: `POST /me/subscription`, `/me/subscription/renew`, `/me/subscription/change`, `/me/subscription/seats` and `/me/credits/packs/{id}/purchase`. Send the host of the visit always; on your main domain it changes nothing.
- **Only the domain changes.** The path and the parameters are the ones of `PAYMENTS.RETURN_URL` and `PAYMENTS.CANCEL_URL`.
- **It is never an open redirect.** It counts only when that host opens the active company **now**, with the rule of `GET /me/organizations/by-domain`: its own domain, or the one of the agency whose brand covers it. Any other host (of another company, invented, `pending`, or with the switch off) is ignored and the customer comes back to your main domain.
- **It never stops a payment.** A wrong `return_host` is not an error.

**Is it standard?** Yes: Shopify and Stripe ask for the return address in each purchase, and checking it against a list of known domains is the usual protection.

A name is stored in lower case, and one with other letters (`app.peluquería.com`) in its DNS form (Punycode). Never accepted: your own domain and its subdomains (the ones of `COMPANY.FRONT_END_HOST`, `COMPANY.BACKEND_HOST` and the target), an IP, `localhost` and the reserved endings (`.local`, `.internal`, `.test`...).

Tests: `test/unit/CustomDomain.test.ts` (the names, the DNS check with a made-up resolver, the switches, the notices and the links) and `test/e2e/OrganizationDomain.e2e.test.ts` (save, verify and remove, the 402, the public routes, two companies and one domain, the invitations, the daily check) and `test/e2e/ReturnHost.e2e.test.ts` (where a payment comes back). No test asks a real DNS.

## 4. Why it was built this way

- **The same schema in both modes.** The alternative was a different set of tables for multi-tenant. That makes the migration between modes a risky schema change and doubles the test matrix. With one schema and a nullable `tenant_id`, going to `multi` only fills data, and `schemaDiff` stays empty in both modes. Cost: three small tables and a column that is unused in `single`. See [ADR 0003](../adr/0003-same-schema-single-and-multi-tenant.md).
- **The filter lives in the repository and fails closed.** The alternatives were a `WHERE` in every query (one forgotten query is a data leak), or a database per tenant (strong isolation but a heavy operation). With a shared database and a filter in `GenericRepository`, the safe path is the default, and "no organization" is an error, not "everything". Cost: a custom SQL query must remember `tenantWhere()`; `createQueryBuilder()` refuses on purpose to remind you. See [ADR 0018](../adr/0018-tenant-filter-fails-closed.md).
- **404 and not 403** for another tenant's row. A 403 says "it exists but you may not". A 404 reveals nothing.
- **Switching organization creates a new session.** Each session (and its tokens) belongs to one organization, so "remove this person from that organization" is "close their sessions there" with the mechanism that already exists, and no extra query on every request. Cost: two browser tabs in two organizations of the same user cannot live together (the second switch closes the first).
- **Roles are global templates**, with the membership choosing one. Per-organization roles would need a different unique index (`UNIQUE(organization_id, code)` does not work in MariaDB when `organization_id` is `NULL`) and a bigger permission cache. It stays as a future improvement; the effective role is already the single point of change.
- **One role per user still holds** ([ADR 0002](../adr/0002-one-role-per-user.md)): the user has one platform role, and one role per membership.

## 5. What it protects

- **Cross-tenant reads and writes**: another organization's rows are invisible for read, list, count, edit and delete, also with a guessed id or a forged `tenant_id` in the body.
- **Forgotten filters**: no organization = error; `createQueryBuilder()` refused.
- **Escalation inside an organization**: nobody gives a role of their level or higher, nor a role with a permission they lack, nor a platform role (`is_org_assignable`).
- **Orphan organizations**: the last owner cannot leave (with row locks, so two at once cannot both succeed).
- **Stale access**: a removed or suspended member loses their token for that organization at once, in all processes.
- **Invitation abuse**: the token is stored as a hash and shown once, is single-use, bound to an email, expires, and a revoked one never works. The token never goes into an event or the audit.
- **Jobs and webhooks without a request** run **without** an organization, so touching a tenant table from them fails until they use `runWithTenant` or `withoutTenant("reason")`. That is intended; it forces a decision.
- **Common mistakes**: a cache key of tenant data without the organization (include it: `currentOrganizationId()`); raw SQL on a tenant table without `tenantWhere()`.

## 6. Study the tests

| File | Look for |
|------|----------|
| `test/e2e/Organizations.e2e.test.ts` | `a user of A never reads, lists, counts, edits or deletes the rows of B (not with another id, not with tenant_id in the body)`; `without a membership nobody enters an organization; without an organization the tenant rows are refused (403)`; `an organization never stays without an active owner, also with two removals at the same time`; `invitations: once, for the invited email, before they expire, and never after a revocation`; `closing an organization ends every session in it...`. |
| same file | `creating an organization makes the user its owner; POST /me/organization gives tokens for it and ends the old session`; `an organization only gives the roles the super admin marked, and never one with a permission its owner lacks`. |
| `test/integration/Tenancy.test.ts` | `multi-tenant mode has the same schema: the migrations are the entities (schemaDiff empty)`; `GenericRepository keeps every query of a tenant entity in the organization of the context, and fails closed without one`; `single -> multi: refused with two organizations; with the confirmation and a backup it moves the data, and it can run again`. |
| `test/unit/Tenancy.test.ts` | `runWithTenant keeps it across awaits; requiredTenant fails closed; withoutTenant needs a reason and is audited`; `multi-tenant: every generic method keeps to the organization of the context; the body never chooses it`; `single mode: nothing changes`. |
| `test/e2e/BillingMulti.e2e.test.ts` | The subscription, the counters and the coupons belong to the organization (see the [billing guide](billing.md)). |
| `test/support/entities/TestTenantNote.ts` and `test/e2e/fixtures/TestTenantNoteRoutes.ts` | The smallest example of a tenant table and its module. |
| `test/e2e/OneAccountManyCompanies.e2e.test.ts` | An owner of a company creates another one (the platform role decides, not the role inside), the switch and the limit also with requests at the same moment, leaving a company, and one trial per owner account. |
| `test/e2e/OrganizationSeats.e2e.test.ts` | The plan limit `members` counts active members plus pending invitations: `402 seats_limit` on invite, add, bring back and accept; two invitations at once with one free seat leave only one. |
| `test/e2e/OrganizationAgency.e2e.test.ts` | The agency: `an agency person that is not assigned cannot enter an assigned workspace...`; `removing a person from the agency removes their access to the workspaces at once`; `the people of a client see nothing of the agency on any route...`; `another agency cannot see or enter foreign workspaces...`; `anti-escalation by rule...`; the two transfers; `the new owner of a transfer is an active member of the workspace...` (same refusal for a stranger and an unknown email, `agency_member`, the limit of companies); `after the transfer the owner of the client may join the agency and be suspended there...`; `a login never enters a client workspace through a hidden row...`; `a session that began directly is marked as coming through the agency...`; `parent billing...`; and `with the switch off nothing exists...`. |

## 7. For interviews

**Q:** What are the three ways to isolate tenants and which does Tenshi use?
**A:** A database per tenant, a schema per tenant, or one shared schema with a tenant column. Tenshi uses the shared schema with `tenant_id`: cheapest to run and migrate, with the isolation enforced in the repository instead of the database.

**Q:** What does "fails closed" mean here?
**A:** If the code cannot tell which organization it acts for, the query is refused (403 `TENANT_REQUIRED`) instead of running without a filter. A missing filter would leak every tenant's data; a refusal only breaks one request.

**Q:** Why does another tenant's row answer 404 and not 403?
**A:** A 403 confirms the row exists. A 404 is what the caller would get for a row that does not exist, so there is nothing to probe (it also stops ID enumeration).

**Q:** How does a background job or webhook, which has no request, know the tenant?
**A:** It does not. The organization lives in `AsyncLocalStorage`, set from the token of a request. A webhook looks up the payment and runs with `runWithTenant(payment.organization_id)`; a system job uses `withoutTenant("reason")`, which is explicit and audited.

**Q:** A user belongs to two organizations. How are permissions decided?
**A:** The token has one active organization and the role of the membership there (`org_role`). Permission checks use that effective role. To act in the other organization the user switches, which closes the old session and issues new tokens.

## 8. Try it yourself

The tenancy rules without a database:

```bash
npx jest test/unit/Tenancy.test.ts
```

Observe `runWithTenant keeps it across awaits; requiredTenant fails closed; withoutTenant needs a reason and is audited` in the list of passing tests, and read what it asserts.

Then with the app running (`npm run dev`) in `single` mode, run `npm run tenancy:status`: it prints the mode, the number of organizations and, per tenant table, how many rows have no organization. To see the full flow with a database, run the e2e test and read its first test next to the responses of this guide (it needs the test database of [TESTING.md](../TESTING.md)):

```bash
npx jest test/e2e/Organizations.e2e.test.ts --runInBand
```

---
**Previous:** [Transactions and concurrency](../core/transactions-and-concurrency.md) · **Next:** [Billing: plans, subscriptions, coupons](billing.md) · **Index:** [Documentation index](../README.md)
