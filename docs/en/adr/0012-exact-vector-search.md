# 0012. Exact vector search over BLOBs, with no vector index

**Status:** accepted

## Context

RAG and semantic matching need nearest-neighbour search over embeddings. MariaDB 11.7+ has a `VECTOR(N)` column type with an HNSW index, and there are dedicated vector databases. Tenshi serves many users and organizations from one database, and each search must stay inside the owner, collection, organization and embedding model.

## Decision

- Vectors are stored as **float32 BLOBs** in `embedding_vectors`, with a B-tree index on source, model and scope. The search **filters first** (owner, collection, organization, model) and then computes the similarity exactly (`tenshi/embeddings`, `tenshi/ai/rag`).
- RAG is **hybrid**: keyword search (FULLTEXT) and vector search are merged with **Reciprocal Rank Fusion** (`AI.RAG.RRF_K`, default 60).
- The **active model** is the one in the configuration, not a database row. Changing it re-indexes in the background (job `embeddings.reindex`); the old vectors are deleted when the new ones are complete.
- The local provider uses `onnxruntime-node` and `@huggingface/tokenizers` (small, permissive licenses), not the larger `@huggingface/transformers`. The recommended model is downloaded from a **pinned commit and SHA-256**.
- The module `embeddings` is off by default; the provider `ai` would send every text to the AI provider and spend credits, and the start warns about it.

## Alternatives considered

- **`VECTOR(N)` with an HNSW index.** The dimension is fixed per column (a new model with another dimension does not fit), and the index applies the `WHERE` filter *after* walking the graph, so a search for one organization among many could return fewer than k results. Exact search with the filter first is correct and isolated.
- **A dedicated vector database.** One more service to run, secure and keep consistent with tenants and deletions.

## Consequences

- Cost grows **linearly with the rows in one scope**: fast with thousands of chunks, slow with hundreds of thousands. Then an HNSW index per model becomes a future improvement.
- `onnxruntime-node` is large (hundreds of MB) and therefore an optional peer ([ADR 0020](0020-optional-dependencies.md)).
- FULLTEXT limits apply (words of 3+ letters, English stopwords, no stemming); after an abrupt MariaDB shutdown run `npm run tenshi rag rebuild-fulltext`.

## Related guides and tests

- [Embeddings, RAG and semantic matching](../modules/embeddings-and-rag.md), [Guardrails](../modules/guardrails.md), [Multi-tenant](../modules/multi-tenant.md)
- `test/integration/Rag.test.ts`, `test/e2e/Rag.e2e.test.ts`, `test/e2e/Embeddings.e2e.test.ts`, `test/unit/Embeddings.test.ts`
