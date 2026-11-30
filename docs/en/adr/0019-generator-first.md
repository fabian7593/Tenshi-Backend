# 0019. Generator first: new modules are generated, then adapted

**Status:** accepted

## Context

Every Tenshi module needs the same twelve or so files (entity, migration, DTO, validations, repository, service, controller, routes, `defineModule`, three test files) written in the same style, with permissions, audited actions and idempotent migrations. Writing them by hand is slow and each person (or AI assistant) makes different mistakes. The standard of the project is enforced by tests, so style drift is costly.

## Decision

- A new module or CRUD **is generated** with `npm run tenshi generate ...`, **then adapted**. The rule is written in `AGENTS.md`, `CLAUDE.md` and the project skills.
- The generator (in `automation/`, not in the runtime) supports:
  - `generate module <Name> [--tenant] [--folder=] [--fields=]`: one table and its files;
  - `generate -- --spec <file>`: several tables, 1-N and N-N relations (with safe defaults: `RESTRICT` when required, `SET NULL` when not, `CASCADE` for join rows), indexes, extra endpoints, permissions and audited actions, checked against a JSON schema;
  - `generate entity` and `generate endpoint` for modules it made (it keeps `module.spec.json` and edits at anchors like `// tenshi:endpoints`);
  - `--dry-run`, `--no-tests`, `--no-contract`.
- It **never overwrites** a file (existing files are reported as `kept`) and it runs `npm run contract` and the tests it wrote.
- Generated code follows the standard: header block, `RuleError` classes with a rules table, `ActionController` so extra endpoints are added as methods, and events `<name>.created/updated/deleted` as audited actions.
- An extra endpoint is generated with a **`TODO` that throws "not written yet"** (a visible 500 with a log reference), so a half-written rule cannot go unnoticed.
- Secrets are never accepted as arguments (`npm run tenshi init` also refuses them).

## Alternatives considered

- **Copy and edit an existing module.** Carries the leftovers of the other module.
- **A runtime CRUD framework with no generated code.** Hides logic that teams need to read, change and test; it also does not generate tests and migrations.
- **Scaffolding with a third-party tool.** Would not know Tenshi's conventions.

## Consequences

- The generator is itself code to maintain; its templates must follow every change to the standard (tests compile what it generates).
- Generated code is a starting point: the business rules in the `TODO` methods are written by hand.
- `generate entity` and `endpoint` only work on modules with a spec; hand-made modules are edited by hand.

## Related guides and tests

- [Modules and the generator](../core/modules-and-generator.md), [Getting started](../GETTING-STARTED.md), [Working with Claude](../WORKING-WITH-CLAUDE.md), [Conventions](../CONVENTIONS.md)
- `test/unit/ModuleGenerator.test.ts`, `test/unit/Spec.test.ts`, `test/e2e/ModuleGenerator.e2e.test.ts`, `test/e2e/SpecGenerator.e2e.test.ts`, `test/unit/Conventions.test.ts`
