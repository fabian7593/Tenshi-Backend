# 0002. One role per user

**Status:** accepted

## Context

Tenshi 2.0 moved roles and permissions from a JSON file to the database. The question was whether a user may have **several** roles (a `user_roles` table) or **one** (`users.role_code`). Many things already rely on "the role of the user": the `role` claim of the JWT, the owner rules by role, `TWO_FACTOR.REQUIRED_ROLES`, feature flags by role, the actor role in the audit trail, the admin check of webhooks.

## Decision

A user has **one role**, stored in `users.role_code`.

- A role is a set of permissions (`module.action` keys, with a scope `own` or `all`). A special combination of permissions is simply a custom role, created in one request.
- Roles have **levels** (for example super admin, admin, owner, client). With one role the level of an actor is unambiguous, which keeps the anti-escalation rules simple: nobody can give a role whose permissions they do not have themselves.
- The super admin has every permission implicitly, so a new module never needs the super admin's role edited.
- The check per request is a lookup by role code (cached in memory, invalidated by [version stamps](0015-cross-process-invalidation-stamps.md)).
- In multi-tenant mode the role *inside an organization* lives in the membership (`organization_members.role_code`), not in a second role list of the user.

## Alternatives considered

- **Several roles per user (`user_roles`).** More flexible, but every point above becomes ambiguous (does the highest level win? are permissions the union?), and anti-escalation gets harder to prove. If it is ever needed it can be added without breaking anything: the effective roles function would return the union and the level would be the maximum.
- **Permissions assigned directly to users.** Maximum flexibility, but unmanageable at scale and impossible to review.

## Consequences

- Simple, auditable authorization: one lookup, one level.
- A person who needs "client + a few admin things" needs a custom role (cost: more roles to maintain).
- Switching to many roles later is possible but would touch the JWT claim and the rules above.

## Related guides and tests

- [Roles and permissions](../modules/roles-and-permissions.md), [Multi-tenant](../modules/multi-tenant.md), [ADR 0018](0018-tenant-filter-fails-closed.md)
- `test/unit/Rbac.test.ts`, `test/integration/RbacAndSessions.test.ts`, `test/e2e/RbacSessions.e2e.test.ts`
