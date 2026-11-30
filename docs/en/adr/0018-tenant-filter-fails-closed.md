# 0018. The tenant filter fails closed

**Status:** accepted

## Context

In multi-tenant mode a bug that forgets the tenant filter leaks one organization's data to another. The framework must make the safe behaviour the default and the dangerous one explicit.

## Decision

- The filter is a **scope of `GenericRepository`**, the same mechanism as the owner rule. The organization lives in an `AsyncLocalStorage` (`tenshi/tenancy/TenantContext.ts`), set from the token for each request. The entities of a module that belong to an organization are listed in `tenantEntities`.
- **Fail closed.** In multi mode, if there is no organization in context, a tenant query is **refused**; it does not return everything. There is no implicit escape: **even the super admin** does not see other organizations unless they enter one (`POST /me/organization`, audited) or the code uses `withoutTenant("reason")`, which is explicit and audited.
- Jobs and queue subscribers run without a request, so they must use `runWithTenant(<organization>)` or `withoutTenant("reason")`; otherwise they fail (closed) when they touch a tenant entity.
- A raw query (`getRepository()`, `query()`, hand-written SQL) on a tenant entity does **not** pass through the filter: it must add `this.tenantWhere()` itself. `createQueryBuilder()` on the generic repository refuses, as a reminder.
- Caches and keys of tenant data include the organization (`currentOrganizationId()`).
- Leaving or switching organization opens a **new session**, so a session and its tokens belong to one organization only; removing someone closes their sessions of that organization.
- A closed organization is not deleted; its rows stay and nobody can enter.

## Alternatives considered

- **Filter by default, with an `unscoped` flag.** One typo bypasses it.
- **Row-level security in the database.** Strong, but MariaDB lacks it, and it ties the framework to one engine.
- **A separate schema or database per tenant.** Strong isolation; heavy operations ([ADR 0003](0003-same-schema-single-and-multi-tenant.md)).

## Consequences

- Application code that uses raw SQL on tenant tables must remember the filter (reviewed by tests and by the rules in the guide).
- Background code must name its tenant or declare the reason for crossing tenants.
- Two tabs in different organizations do not coexist (the second switch closes the first session).

## Related guides and tests

- [Multi-tenant (organizations)](../modules/multi-tenant.md), [Billing](../modules/billing.md), [ADR 0002](0002-one-role-per-user.md)
- `test/unit/Tenancy.test.ts`, `test/integration/Tenancy.test.ts`, `test/e2e/BillingMulti.e2e.test.ts`, `test/e2e/CreditsMulti.e2e.test.ts`
