# 0017. The API contract is generated from the code

**Status:** accepted

## Context

A backend needs an API description (OpenAPI), a Postman collection and a client for front-end developers. Written by hand, all three go stale. Tenshi already has routes that declare, in a `RequestHandlerBuilder`, their role module, permission, required fields, DTO, credits and transaction.

## Decision

- The OpenAPI 3.1 document is **built from the code**, with nothing written by hand (`tenshi/openapi/`):
  - A **probe** (`RouteProbe`) runs each route's last handler with a fake request until `RequestHandlerBuilder.build()` throws a special stop with the `RequestHandler` the route built. Nothing after `build()` runs (no controller, service or database).
  - A **collector** reads the permission, the body shape and the response shape (from the DTO and the TypeORM columns). A permission is published only if it is exact: guessing would be worse than saying nothing.
  - **Rule for routes:** build the `RequestHandlerBuilder` **first**. Protocol routes that do not use the builder (tus, `/openapi.json`) are marked `noProbe()`; extra facts are added with `describe()`.
- **Defense in depth:** while probing, database access, transactions, provider calls, outbound HTTP and email are blocked (`assertNotProbing`). The probe times out after 1 second.
- **Production never probes.** `/openapi.json` serves the file made by `npm run openapi`, filtered to the modules that are mounted and on; with `OPENAPI.PRODUCTION = "off"` (default) it answers 404, or `"protected"` (JWT, API key and the `openapi.read` permission). Swagger UI is development only.
- The **Postman collection** and the **TypeScript client** are generated from the OpenAPI document (`npm run postman`, `npm run client`; `npm run contract` does all three). Special Postman scenarios live in `automation/postman-scenarios.json`; generated files are not edited by hand.
- A test fails when a route is added or changed and the generated files are stale. `npm run contract -- --check` does the same check.

## Alternatives considered

- **Hand-written OpenAPI or decorators on each route.** Needs rewriting every route and drifts.
- **Static analysis of the source.** Cannot see the values the builder holds at run time.
- **Generate at runtime in production.** Slower, and runs route code on a production server.

## Consequences

- A route that does real work before `build()` would run it with a fake request (mitigated by `noProbe()`, the timeout and a test that finds routes that cannot be probed).
- Routes that read their body inside the controller show a free-form object until you add `describe()`.
- The generated files are large and are versioned (`openapi.json`, the client, the collection).

## Related guides and tests

- [OpenAPI, Postman and the TypeScript client](../modules/openapi-and-generator.md), [Layers and a request](../core/request-lifecycle.md), [ADR 0019](0019-generator-first.md)
- `test/unit/OpenApiProbe.test.ts`, `test/unit/OpenApiBuilder.test.ts`, `test/unit/ContractGenerators.test.ts`, `test/e2e/OpenApi.e2e.test.ts`
