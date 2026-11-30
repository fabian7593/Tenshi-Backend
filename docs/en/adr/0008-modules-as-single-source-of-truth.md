# 0008. Modules as the single source of truth

**Status:** accepted

## Context

Early 2.0 builds turned features on with scattered flags (`AI.ENABLED`, `OAUTH.ENABLED`, `PAYMENTS.ENABLED`, `WEBHOOKS.ENABLED`, `QUEUE.ENABLED`, `VECTOR.ENABLED`), and each feature registered its routes, entities, migrations, jobs and permissions in different files. A feature could be "on" in one place and missing in another.

## Decision

- A feature is **one module**, declared once with `defineModule`: routes, entities, migrations (a folder per module), jobs, queue handlers, subscribers, privacy handlers, permissions (with `grantTo`), UDC types, audited actions, tenant entities, `dependsOn`, MCP tools.
- `MODULES` in the configuration is the **only switch**. The old `*.ENABLED` flags are gone; an old file that still has one is read as an alias with a deprecation warning. Core modules (config, health, auth, users, roles, logs, audit, privacy) are always on.
- **Installed is not the same as enabled.** The tables of a module exist only if it was on (or installed) when the connection started. Turning off keeps data; deleting data is a separate, confirmed command (`module purge`). Details in [Modules and the generator](../core/modules-and-generator.md).
- The registry enforces `dependsOn` at start and in hot reload (a module another enabled module needs cannot be turned off).
- The application's composition is one file, `src/appModules.ts`, read by the app, the CLIs and the tests.

## Alternatives considered

- **Keep per-feature flags.** They drift from what is installed and from each other.
- **Auto-discover modules by scanning folders.** Implicit, slow, and impossible to type-check or order.
- **A plugin package system.** More infrastructure than a monorepo-style framework needs today.

## Consequences

- Adding a feature means writing (or generating) one `defineModule` and one line in `APP_MODULES`.
- A module must be written with care about off state: its subscribers, jobs and routes must tolerate being inactive.
- Some per-process settings stay outside `MODULES` on purpose (`JOBS.ENABLED`, `AUDIT.ENABLED`).

## Related guides and tests

- [Modules and the generator](../core/modules-and-generator.md), [Architecture](../ARCHITECTURE.md#4-module-registry-and-boot-sequence), [Configuration](../CONFIGURATION.md)
- `test/unit/ModuleRegistry.test.ts`, `test/integration/Modules.test.ts`, `test/e2e/HotReload.e2e.test.ts`
