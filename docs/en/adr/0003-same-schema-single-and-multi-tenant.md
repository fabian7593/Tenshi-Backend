# 0003. The same schema in single and multi-tenant mode

**Status:** accepted

## Context

Tenshi can run for one customer (`TENANCY.MODE = "single"`) or for many organizations (`"multi"`). The question was whether the two modes should have different database schemas (tenant columns only when multi is on) or the same schema.

## Decision

**The schema is identical in both modes.**

- Entities that belong to an organization (declared in `tenantEntities` of the module) always have a nullable `tenant_id` column.
- The module `organizations` (organizations, members, invitations) is on by default but only *works* with `TENANCY.MODE = "multi"` (its routes answer 404 in single mode). Its tables exist in both.
- Moving from single to multi is a **change of data**, not of schema: `npm run tenshi tenancy to-multi` creates the default organization and the memberships, then you set the mode and restart. The mode is fixed for the life of a process.
- In single mode the tenant filter is off and nothing changes for the application.

## Alternatives considered

- **Different schemas per mode** (tenant columns added by a migration when multi is enabled). Cheaper tables in single mode, but the schema diff would depend on a setting, tests would need two databases, and switching would be a risky migration.
- **A database or schema per tenant.** Strongest isolation, but connection management, migrations and cross-tenant admin queries become much heavier.

## Consequences

- One set of migrations and one test database for both modes.
- A small storage cost: a nullable column and an index on tenant tables even in single mode.
- The first move to multi needs a confirmed command, and rows without an organization are invisible in multi mode until it runs.
- Application tables must declare their tenant entities to be filtered ([ADR 0018](0018-tenant-filter-fails-closed.md)).

## Related guides and tests

- [Multi-tenant (organizations)](../modules/multi-tenant.md), [Architecture](../ARCHITECTURE.md#5-multi-tenant)
- `test/unit/Tenancy.test.ts`, `test/integration/Tenancy.test.ts`, `test/e2e/BillingMulti.e2e.test.ts`
