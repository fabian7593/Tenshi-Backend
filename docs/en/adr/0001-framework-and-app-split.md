# 0001. `tenshi/` is the framework, `src/` is only the application

**Status:** accepted

## Context

In Tenshi 1.x the framework code and the application's code lived together under `src/`. A project that wanted to take a new Tenshi version had to merge changes by hand, and it was never clear which files were "ours" and which were "the framework's". Built-in features (users, roles, billing, AI...) sat next to the project's own modules.

## Decision

- `tenshi/` is the **whole framework**: the core folders, the modules that come with it (`tenshi/builtin/`), their entities, migrations, CLIs, seeds, templates, messages and the entry point (`tenshi/index.ts`, `tenshi/app/App.ts`).
- `src/` is **only the application**: `server.ts`, `appModules.ts` (the composition), and the folders `modules`, `entity`, `migrations`, `prompts`, `seeds`. A clean project has these folders almost empty.
- The framework **never imports from `src/`**. It finds the composition by a path convention: `tenshi/app/Composition.ts` loads `src/appModules`. The aliases `@modules/*`, `@entity/*`, `@index/*`, `@data/*` point inside `src/` and are not allowed in `tenshi/`.
- The messages of the application (`src/data/json/messages.json`) are added to the framework's and **override** them.
- A built-in module is not edited: if a project needs different behaviour it copies the module into `src/modules` (or extends it from there).

## Alternatives considered

- **Publish the framework as an npm package.** Cleaner for upgrades, but a project could not read or step through the code easily, and the learning goal of the repository suffers. The folder split keeps the door open to publish later.
- **A monorepo with workspaces.** More tooling (workspace linking, build order) than the benefit for one framework and one app.
- **Keep everything in `src/` and rely on discipline.** This is what 1.x did, and the boundary eroded.

## Consequences

- Upgrading is mostly replacing `tenshi/`; the application keeps its own folders.
- Someone who edited a built-in module in 1.x must move those changes into a module of their own (see [Upgrading](../UPGRADING.md)).
- The rule is enforced, not just written: an architecture test fails if `tenshi/` imports application code, and ESLint (`no-restricted-imports`) repeats it. The aliases of `tsconfig.json`, `jest.config.js` and `tenshi/aliases.ts` must stay equal (also tested).
- The convention (`src/appModules`) is not a static import, which is why the architecture test allows it.

## Related guides and tests

- [Architecture](../ARCHITECTURE.md), [Modules and the generator](../core/modules-and-generator.md), [Conventions](../CONVENTIONS.md)
- `test/unit/Architecture.test.ts`, `test/unit/AppMessages.test.ts`
