# 0021. Roles per company: templates copied on the first edit

**Status:** accepted

## Context

In multi-tenant mode every company used the same global roles (owner, admin, member). Team SaaS products (issue trackers, code hosting, chat) let each company adjust what its admins and members may do, and often let it make roles of its own. Two risks come with that: a change in one company must never reach another, and editing roles must never become a way to climb (an admin giving itself more than it has, or touching the owner).

## Decision

- The global roles are **templates**. A template marked `org_editable` can be edited by a company: the **first edit makes the company's copy** (same code, `based_on` = the template, `organization_id` = the company). Members keep their role code, so nobody is reassigned: they simply get the company's version. `reset` deletes the copy and the template applies again.
- A company may also make **roles of its own**, at levels 11 to 59 (between the member, 10, and the admin, 60), at most 50.
- **The ladder:** owner 70 (the super admin of the company), admin 60, own roles 11 to 59, member 10. The golden rule: **nobody acts on a role or a person at their level or above, and nobody gives a permission they do not hold** (with a scope at least as wide). A company's role only holds permissions of the `organization` area, never of the platform. The owner role is never editable.
- Not every company has every role: only the owner and the member are needed; the admin template is optional and each company makes only the roles it needs.
- **What a person sees:** the roles below its level and its own role. A role at its level or above is not listed, and every route answers `404` for it, as if it did not exist: the hierarchy of the company stays private (the same answer as a role of another company, so nothing can be learned by trying codes).
- The permission is `organization.role_manage`: the owner has it and may give it to the admin, who then edits only roles below 60.
- The effective role is `PermissionService.effectiveRole(code, organization)`: the company's version when it has one, else the template. It is cached per company (at most 500 companies in memory, least recently used out first) and follows the stamp `roles:<organization>` ([ADR 0015](0015-cross-process-invalidation-stamps.md)), so a change in one company does not empty the cache of the others.
- Uniqueness per company: the generated column `scope_key` (the company id, or `''` for the templates) with `UNIQUE(scope_key, code)`.
- Every change locks the row of the company (`SELECT ... FOR UPDATE`): two changes at the same moment are applied one after the other. Each one is audited (`organization.role_*`).
- The switch `TENANCY.ORG_CUSTOM_ROLES`: off, the changes answer `409 custom_roles_disabled`, members work with the templates and **nothing is deleted**; on again, the company's roles are back.

## Alternatives considered

- **Every company gets a full copy of every role when it is created.** Simple reads, but a fix to a template never reaches the companies, and every template change needs a migration of N copies.
- **Per-company overrides** (a table of "+permission / −permission" over the template). Fewer rows, but the effective role becomes a merge that is hard to review and hard to explain on a screen.
- **Separate role tables for companies.** Strong isolation, but two code paths for the same concept.
- **Several roles per member.** See [ADR 0002](0002-one-role-per-user.md): it makes the level and the anti-escalation rules ambiguous.

## Consequences

- A change to a template reaches every company that did not copy it; a company that copied keeps its copy until it resets it (the screen shows it as "customized").
- One cache entry and one stamp per active company (bounded memory).
- Some requests are impossible on purpose: an admin cannot edit the admin role, not even its own company's copy; only the owner can.

## Related guides and tests

- [Roles and permissions](../modules/roles-and-permissions.md), [Multi-tenant](../modules/multi-tenant.md), [ADR 0002](0002-one-role-per-user.md), [ADR 0015](0015-cross-process-invalidation-stamps.md), [ADR 0018](0018-tenant-filter-fails-closed.md)
- `test/e2e/OrganizationRoles.e2e.test.ts`, `test/unit/OrganizationRoleValidations.test.ts`, `test/integration/RbacAndSessions.test.ts`, `test/unit/Tenancy.test.ts`
