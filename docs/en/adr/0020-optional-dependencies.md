# 0020. Heavy or rarely used dependencies are optional

**Status:** accepted

## Context

Tenshi integrates with many things (Redis, S3, PDF parsing, a local embedding model, Swagger UI). Most projects use only a few. Installing everything for everyone makes installs slow and large (one native runtime is hundreds of MB), enlarges the supply-chain surface, and may bring licenses a team does not want.

## Decision

- Packages that only some projects need are **optional**, and the code loads them **only when the feature is used**, with a clear error if the package is missing:

  | Package | Used for | How declared |
  |---|---|---|
  | `ioredis` | Redis cache (`CACHE.DRIVER = "redis"`) | `optionalDependencies` |
  | `@tus/server`, `@tus/file-store`, `@tus/s3-store` | resumable uploads | `optionalDependencies` |
  | `unpdf`, `mammoth` | text extraction from PDF and DOCX | `optionalDependencies` |
  | `swagger-ui-dist` | `/docs` in development | `optionalDependencies` |
  | `@huggingface/tokenizers` | local embeddings tokenizer | `optionalDependencies` |
  | `onnxruntime-node` | local embedding model runtime (large, native) | optional **peer** dependency (`peerDependenciesMeta`) |

- `npm ci --omit=optional` gives a smaller install; a feature that needs a missing package answers a message that names the package (for example Redis stops the start, the tus routes answer 503, `/docs` answers 404 with the reason, and `/openapi.json` keeps working).
- **`pm2` is not a dependency at all**; it is installed by whoever wants it ([ADR 0016](0016-native-cluster-pm2-optional.md)).
- A new dependency must be justified: license compatible with Apache-2.0, size, and whether it can be optional. Prefer a few lines of owned code to a package (the MCP protocol and the TypeScript client were written in-house for this reason).
- Test doubles replace every optional integration, so the default test suite needs none of them.
- Database drivers (`mysql2`, `pg`, `mssql`) and `bcrypt` are regular dependencies because the factory and the auth module need them in every install.

## Alternatives considered

- **Everything as a normal dependency.** Simple, but large installs and a bigger attack surface.
- **Separate packages per integration (a monorepo of plugins).** Cleaner boundaries, much more release overhead.
- **Ask users to install the package by hand with no declaration.** Version drift and no lockfile hash.

## Consequences

- Each optional feature needs a lazy `require`/`import` and a clear error path, and a test of that path.
- `npm audit` and the lockfile still cover optional packages (their hashes are pinned).
- The Docker image installs optional packages unless built with `npm ci --omit=optional`.
- Some optional packages have install scripts (for example `onnxruntime-node` may fetch extra binaries on some platforms): review them before production.

## Related guides and tests

- [Cache](../modules/cache.md), [Uploads](../modules/uploads.md), [Embeddings, RAG and semantic matching](../modules/embeddings-and-rag.md), [Deployment](../DEPLOYMENT.md), [Configuration](../CONFIGURATION.md)
- `test/unit/OwaspLlmTop10.test.ts` (supply-chain rules), `test/unit/Cache.test.ts`, `test/unit/NativeCluster.test.ts`
