# Embeddings, RAG and semantic matching

> **Modules covered:** `embeddings`, `rag`, `semantic`, `vector`
> **Level:** advanced  ·  **Reading time:** 15 min

## Contents

- [1. What it is and what it is for](#1-what-it-is-and-what-it-is-for)
- [2. A small, complete example](#2-a-small-complete-example)
- [3. How it works inside](#3-how-it-works-inside)
- [4. Why it was built this way](#4-why-it-was-built-this-way)
- [5. What it protects](#5-what-it-protects)
- [6. Study the tests](#6-study-the-tests)
- [7. For interviews](#7-for-interviews)
- [8. Try it yourself](#8-try-it-yourself)

## 1. What it is and what it is for

An **embedding** turns a text into a list of numbers (a vector) so that texts with a similar meaning end up close to each other. **RAG** (retrieval-augmented generation) uses this: you save documents, search the ones closest to a question, and give only those pieces to the model so that it answers with **citations** instead of inventing.

Four modules work together:

| Module | What it gives you |
|---|---|
| `vector` | Support for the vectors of MariaDB 11.7+, or of PostgreSQL with pgvector (checked at start). MySQL and SQL Server have none: there the RAG searches by words ([which database](../DATABASES.md)). |
| `embeddings` | Turns text into vectors (local model, AI provider, or fake), stores them with their model, re-indexes when the model changes. |
| `rag` | Documents, chunks, hybrid search (words + meaning) and answers with citations. |
| `semantic` | A small sample module: notes found by vector. The `SemanticMatcher` class (in `tenshi/matching`) compares requirements with evidence. |

## 2. A small, complete example

The responses below were produced with the **fake** embeddings (deterministic "hashing" vectors, no network, no model download), so everything runs offline.

**Step 1: save a document.** It answers at once, `queued`: indexing is a job of the queue.

```bash
curl -X POST http://localhost:3000/rag/documents \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "source": "refunds.md",
        "text": "Refund policy. You can ask for a refund within 30 days of the purchase.",
        "collection": "manuals" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 185,
    "collection": "manuals",
    "source": "refunds.md",
    "title": null,
    "status": "queued",
    "revision": 1,
    "char_count": 71,
    "chunk_count": 0,
    "error_message": null,
    "extraction_id": null,
    "indexed_date": null,
    "created_date": "2026-11-30T00:10:48.000Z",
    "updated_date": "2026-11-30T00:10:48.000Z"
  },
  "info": "The document was saved and queued to be indexed: GET /rag/documents/:id shows when it is ready"
}
```

| Field | Meaning |
|---|---|
| `source` + `collection` | Identity of the document for its owner. The same source again updates the same document. |
| `status` | `queued`, `indexing`, `indexed` or `failed` (`error_message` says why). |
| `revision` | Goes up when the text changes. The same text again does nothing. |
| `chunk_count` | Pieces the text was split into (0 until indexed). |

Later `GET /rag/documents/185` shows `"status": "indexed"`, `"chunk_count": 1` and an `indexed_date`. (I saved two more short documents, `office.md` and `shipping.md`, in the same collection.)

**Step 2: search.** `POST /rag/search` finds the pieces nearest to the query, with no model call:

```bash
curl -X POST http://localhost:3000/rag/search \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "query": "refund within 30 days", "collection": "manuals", "k": 2 }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "mode": "hybrid",
    "hits": [
      {
        "n": 1, "document_id": 185, "source": "refunds.md", "title": null, "chunk_index": 0,
        "content": "Refund policy. You can ask for a refund within 30 days of the purchase.",
        "score": 0.03278688524590164,
        "matched_by": ["vectors", "keywords"]
      },
      {
        "n": 2, "document_id": 187, "source": "shipping.md", "title": null, "chunk_index": 0,
        "content": "Shipping. Orders are sent in 2 days and shipping is free over 50 euros.",
        "score": 0.03225806451612903,
        "matched_by": ["vectors", "keywords"]
      }
    ]
  },
  "info": "Get Entries Successful"
}
```

| Field | Meaning |
|---|---|
| `mode` | `hybrid` (vectors + words) when the module `embeddings` is on, `keywords` when it is off. |
| `matched_by` | Which searches found this piece. Found by both is a strong signal. |
| `score` | The **RRF** score (see below), not a cosine. Only the order matters. |

With the module `embeddings` off the same request answers `"mode": "keywords"`, and `matched_by` is `["keywords"]` with a FULLTEXT score such as `4.749...` for `refunds.md`. The RAG works in both modes.

**Step 3: ask.** `POST /rag/ask` searches, gives the numbered pieces to the model and checks the citations in code. (Here the fake model answers a fixed text; a real one writes its own.)

```bash
curl -X POST http://localhost:3000/rag/ask \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "question": "How many days do I have for a refund?", "collection": "manuals", "k": 2 }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "answer": "You have 30 days to ask for a refund [1].",
    "grounded": true,
    "citations": [
      { "n": 1, "document_id": 185, "source": "refunds.md", "title": null, "chunk_index": 0,
        "excerpt": "Refund policy. You can ask for a refund within 30 days of the purchase." }
    ],
    "sources": [
      { "n": 1, "document_id": 185, "source": "refunds.md", "chunk_index": 0, "score": 0.03278688524590164 },
      { "n": 2, "document_id": 187, "source": "shipping.md", "chunk_index": 0, "score": 0.03225806451612903 }
    ],
    "mode": "hybrid",
    "usage": { "input_tokens": 217, "output_tokens": 11, "total_tokens": 228 },
    "model": "fake-chat",
    "provider": "fake"
  },
  "info": "Get Entries Successful"
}
```

| Field | Meaning |
|---|---|
| `grounded` | `true` only when the answer cites at least one real source. |
| `citations` | Only the `[n]` marks of the answer that exist in the sources. A made-up `[7]` is dropped. |
| `sources` | Everything that was given to the model, with its score. |

When nothing is found (a question about a "parking lot" in an empty collection) the answer is `"answer": "I could not find anything about that in the documents."`, `"grounded": false`, empty `citations` and `sources`, and **the model is not called** (`usage` all zeros).

**Step 4: see the embeddings state (admin).** `GET /embeddings/status`:

```json
{
  "data": {
    "provider": "fake",
    "model": "fake:hashing-384",
    "sends_text_outside": false,
    "warning": null,
    "reindex": {
      "id": 45, "model": "fake:hashing-384", "provider": "fake", "dimensions": 384, "status": "active",
      "total": 3, "done": 3, "percent": 100, "error_message": null,
      "started_date": "2026-11-30T00:10:49.000Z", "finished_date": "2026-11-30T00:10:50.000Z"
    },
    "percent": 100,
    "vectors": 3,
    "models": [ { "id": 45, "model": "fake:hashing-384", "status": "active", "percent": 100, "...": "..." } ]
  },
  "info": "Get Entries Successful"
}
```

| Field | Meaning |
|---|---|
| `sends_text_outside` | `true` with provider `ai`: every text is sent to an AI vendor. |
| `warning` | The text of that warning (null for `local` and `fake`). |
| `reindex.status` | `indexing`, `active`, `superseded` or `failed`. `percent` is the progress. |
| `vectors` | How many vectors of the active model exist. |

**Step 5: the semantic matcher** (code, not a route). It tells how well each requirement is covered by some evidence:

```ts
const matcher = new SemanticMatcher();   // embeddings if the module is on, else keywords
const results = await matcher.match(
  ["Refund within 30 days", "Speaks Japanese"],
  ["You can ask for a refund within 30 days of the purchase.", "Orders are sent in 2 days."],
  { purpose: "docs:match", userId });
```

Real result with the fake embeddings (`mode: "embeddings"`, thresholds `covers 0.75`, `partial 0.5`):

```json
[
  { "requirement": "Refund within 30 days", "verdict": "partial", "score": 0.6666666666666666,
    "evidence": "You can ask for a refund within 30 days of the purchase.", "evidenceIndex": 0 },
  { "requirement": "Speaks Japanese", "verdict": "missing", "score": 0,
    "evidence": "You can ask for a refund within 30 days of the purchase.", "evidenceIndex": 0 }
]
```

`verdict` is `covers`, `partial` or `missing`; `score` is the cosine similarity of the best evidence (a negative one counts as 0). Fake vectors only share words, so the score is lower than a real model would give: the thresholds depend on the model.

## 3. How it works inside

**Ingestion**

```mermaid
flowchart LR
    A[POST /rag/documents] --> B[transaction: lock row, hash, revision]
    B --> C[job rag.ingest]
    C --> D[TextChunker: 800 chars, overlap 100]
    D --> E{embeddings on?}
    E -- yes --> F[IEmbedder.embed chunks]
    E -- no --> G[only chunks]
    F --> H[transaction: replace chunks + vectors]
    G --> H
    H --> I[status indexed]
```

1. The route validates (`source` + `text`, or the `extraction_id` of a finished text extraction), saves the row in a transaction with the row locked, and enqueues `rag.ingest` with the key `<doc>:<revision>`. Two identical requests at once give one document.
2. The job runs inside the organization of the document. It splits the text with `TextChunker` (`AI.RAG.CHUNK_SIZE` 800, `CHUNK_OVERLAP` 100), embeds the chunks **before** the transaction, then replaces chunks and vectors in one transaction. A job of an old revision does nothing.
3. Errors: the queue retries; after the last attempt the document is `failed` with the reason.

**Hybrid search and RRF.** With embeddings on, `RagService.search` runs two searches: the nearest vectors (exact `VEC_DISTANCE_COSINE` in SQL, filtered by source, model, dimensions, owner/collection and tenant) and a search by words on the search terms (stop words removed): `FULLTEXT` (`MATCH ... AGAINST`) in MariaDB and MySQL, the text search of PostgreSQL, or how many of the words each piece has in SQL Server. Then it merges the two ranked lists with **Reciprocal Rank Fusion** ([RRF](../GLOSSARY.md#rrf)):

```
score(chunk) = sum over lists of 1 / (k + position)     k = AI.RAG.RRF_K (60)
```

A chunk that is first in both lists gets `1/61 + 1/61 = 0.0328`, exactly the first score in the response above. RRF needs no scale: cosine and FULLTEXT scores cannot be added, but positions can.

**Answers with citations.** `GroundedPrompt` numbers the sources, tells the model to use only them, and then the code keeps only the `[n]` that exist. No fragments means no model call. Configure `AI.RAG.TOP_K` (4) and `AI.RAG.REQUIRE_CITATIONS` (true).

**Embedders (Adapter + Factory).** `IEmbedder` with three adapters, chosen by `EMBEDDINGS.PROVIDER`:

| Provider | Where the text goes | Needs |
|---|---|---|
| `local` (default) | Stays in your server. A multilingual ONNX model runs inside Node (`onnxruntime-node`, tokenizer in pure JS). | The model files: run `npm run embeddings:download` (about 240 MB, Apache-2.0). |
| `ai` | **Sent to the AI provider** of `EMBEDDINGS.AI_PROFILE` and it **spends tokens and AI credits**. A warning is printed at start and shown in `GET /embeddings/status`. | The module `ai`. |
| `fake` | Nowhere. Deterministic hashing vectors. | Nothing. The production guard refuses it. |

**Cost warning, again:** with `ai`, indexing 10,000 chunks means 10,000 texts sent to a vendor and charged. With `local` it costs only CPU.

**The local model.** `npm run embeddings:download` without options only prints what it would download (model name, source, size, license, folder). With `-- --yes` it downloads the files into `EMBEDDINGS.LOCAL.PATH` through `.part` files. The model is pinned to one commit and the SHA-256 of every file is checked: a file with another hash is deleted and the download fails. If you start with `local` and the model or the two packages are missing, **the start stops** with a message that says what to do (it never downloads by itself). `onnxruntime-node` is an optional dependency ([ADR 0020](../adr/0020-optional-dependencies.md)); `npm ci --omit=optional` skips it.

**Each vector knows its model.** `embedding_vectors` stores `model`, `dimensions` and the vector as float32 binary. When you change the model (a hot config reload, or a restart), `syncActiveModel()` creates the new model row as `indexing`, marks the older ones `superseded` and enqueues `embeddings.reindex` once, even with several processes. The job embeds only what has no vector of the new model, keeps a cursor, and at the end deletes the old vectors. While it runs, searches use only the active model and the rest is found by words. `POST /embeddings/reindex` starts one by hand (409 if one is running).

**Routes**

| Route | Permission | Notes |
|---|---|---|
| `POST /rag/documents`, `GET /rag/documents`, `GET /rag/documents/:id`, `DELETE /rag/documents/:id` | `rag.create`, `rag.get_all`, `rag.get_by_id`, `rag.delete` (admin, client) | The sources of the space (see below): single mode, each user their own and an admin all; multi-tenant, the ones of the company, and adding or deleting also needs `rag.manage`. Audited: `rag_document.ingested`, `rag_document.deleted`. |
| `GET /rag/documents/:id/versions`, `PATCH /rag/documents/:id`, `GET /rag/shared` | `rag.get_by_id`, `rag.manage` (admin, owner), `rag.get_all` | Versions of a source; an agency shares a source with its client workspaces; what the agency shares (3.1.8). |
| `GET /rag/documents/:id/text` (3.1.27) | `rag.get_by_id` | What the AI reads of a source, to show it on the screen. No credits. |
| `GET /rag/documents/:id/file` (3.1.27) | `rag.get_by_id`; in multi-tenant also `rag.download` (admin, owner) | The file itself. Audited: `rag_document.downloaded`. |
| `POST /rag/search` (`rag.get_all`), `POST /rag/ask` (`rag.create`, it calls a model) | `rag.get_all`, `rag.create` | Always over the space of the request (the person, or the company), plus what its agency shares. `/rag/ask` answers 503 if the module `ai` is off. Shares `AI.RATE_LIMIT`. |
| `GET /embeddings/status`, `POST /embeddings/reindex` | `embeddings.read`, `embeddings.reindex` (admin) | Reindex is audited as `embeddings.reindex_started`. |

**Sources of each space (3.1.8).** The documents of the RAG are the sources of a *space*: the same owner as the wallet of credits, so there is nothing new to set.

| SaaS shape | Whose sources | Who reads them | Who changes them |
|---|---|---|---|
| No companies (single mode) | Each person | Only that person (an admin lists, reads and deletes all) | That person (`rag.create`, `rag.delete`) |
| Per company (multi-tenant) | The company | Every member with `rag.get_all` | Who also has `rag.manage` (admin and owner by default) |
| Agency (`TENANCY.SUB_ACCOUNTS`) | The agency, and each client workspace apart | Each one its own; a client workspace also reads, read only, what its agency shares | Each one its own; only the agency shares |

- A new text for the same source is a **version**: `GET /rag/documents/:id/versions` says who added each one and when. Only the current text is kept and searched. `uploaded_by` in a document is who added its current version; in `GET /rag/documents`, `uploaded_by_name` is their name (3.1.17).
- The agency shares with `PATCH /rag/documents/:id` and `{ "shared_with_clients": true }` (`rag.manage`, audited as `rag_document.sharing_changed`). The client workspaces it still owns (not handed over) find that source in `/rag/search` and `/rag/ask` with `from_agency: true`, list it in `GET /rag/shared`, open it and read its versions. They never change, delete nor share it, and never see who of the agency added it. Anything that is not an agency answers 409.
- Moving the platform between modes (`tenancy:to-multi`, `tenancy:to-single`) gives each source the space of the new mode: to its company, or back to the person who added it. Moving back undoes it.
- Erasing an account deletes the sources of its own space. In a company the sources stay; only who added them is forgotten.

```bash
# The agency shares source 42 with its client workspaces
curl -X PATCH https://api.example.com/rag/documents/42 \
  -H "Authorization: Bearer $TOKEN" -H "x-api-key: $API_KEY" \
  -H "Content-Type: application/json" -d '{"shared_with_clients": true}'
```

**See a source, and download it (3.1.27).** An answer cites `policy.pdf`, and the person wants to check it:

```bash
curl https://api.example.com/rag/documents/42/text -H "Authorization: Bearer $TOKEN" -H "x-api-key: $API_KEY"
# → { "data": { "source": "policy.pdf", "kind": "pdf", "text": "Refunds take 30 days...", "cut": false, "can_download": true } }
curl -OJ https://api.example.com/rag/documents/42/file -H "Authorization: Bearer $TOKEN" -H "x-api-key: $API_KEY"
```

- **Reading** is for everybody who may read the source. `text` is what the AI reads of it, at most 100,000 characters (`cut: true`: the file has more); `kind` is `pdf`, `docx` or `text`.
- **Downloading** gives the original PDF or Word while the storage has it, or its text as `.txt`. In a company it also needs `rag.download`, which the admin and the owner have: reading one page on the screen is not the same as taking the whole contract home. Give it to another role in the screen of the roles. Without it, `403`, and `can_download: false` tells the screen to hide the button.
- A source shared by an agency is read by its client workspaces, and only the agency downloads it.
- Each download of a source is in the audit log, with who and when (`rag_document.downloaded`).
- The attachments of a conversation have the same two routes, only for the owner of the conversation ([AI and agents](ai-and-agents.md)).

**Which one do I choose?** (¿Cuál elijo?)

| You want | Do this |
|---|---|
| Each person keeps private notes | No companies (single mode): each person's sources are theirs. |
| A team shares one knowledge base and a few people curate it | Per company: give `rag.manage` only to the curators. |
| An agency gives all its clients the same base documents (a style guide, the terms) | Agency: share those sources; each client adds its own on top. |
| The team reads the documents, but nobody takes the files away | Leave `rag.download` only in the owner and the admin (the default). |
| Everybody in the company may take the files | Give `rag.download` to their role. |
| A client must not see a draft of the agency | Do not share it, or stop sharing it: it ends at once. |

**Limits of the sources (3.1.9).** A plan says how much a space keeps, with two plan limits the admin of the plans edits:

| Plan limit | What it counts | Past it |
|---|---|---|
| `rag.documents` | The sources of the space (not deleted) | `402` with `reason: "rag_limit"`, `metric`, `limit`, `used`, `plan`, `upgrade_available` |
| `rag.storage_mb` | The text they keep, in MB (1 MB = 1 048 576 characters) | the same |

- A plan without one of them has no such limit; without the module `billing` there are none. They are checked when a source is added or replaced (a replacement that does not grow always passes). A plan with a lower limit deletes nothing: it only stops new sources until they fit.
- Both count what exists now, in both modes, so `GET /me/usage` shows them as they are.
- The attachments of a conversation never count (see [ai-and-agents](ai-and-agents.md), 3.1.9). One file is limited by `uploads.max_file_mb` and the text of one document by `AI.LIMITS.MAX_DOCUMENT_CHARS`.
- `GET /rag/limits?chars=12000` shows all of it **before** an upload: `documents` and `storage_mb` (`used`, `limit`), `max_file_mb`, `max_document_chars` and `index_credits`, about how many credits indexing that text costs (`0` with local embeddings).

**Which one do I choose? (limits of the sources)**

| Your SaaS | Set | Why |
|---|---|---|
| Free plan to try it | `rag.documents` 5, `rag.storage_mb` 1 | enough to see answers with citations, not to replace a paid plan |
| Paid plans | grow both with the price | the text kept and its vectors are what the sources cost you |
| One plan, few customers | no limit | nothing to explain; `AI.LIMITS.MAX_DOCUMENT_CHARS` still caps one document |
**Configuration** (see [CONFIGURATION.md](../CONFIGURATION.md)): `MODULES.vector`, `MODULES.embeddings` (off by default; it depends on `vector` and `queue`), `MODULES.rag` (on), `EMBEDDINGS.PROVIDER` (`local`), `EMBEDDINGS.BATCH_SIZE` (32), `EMBEDDINGS.LOCAL.*` (model, path, 384 dimensions, 128 tokens), `VECTOR.DIMENSIONS` (384), `AI.RAG.*`, and `MATCHER.PROFILES.<name>.EMBEDDINGS|KEYWORDS.{COVERS, PARTIAL}` for the matcher thresholds.

**Maintenance CLI.** After an abrupt shutdown of MariaDB the FULLTEXT index can find nothing even if the rows are there. `npm run rag:rebuild-fulltext` rebuilds it (`OPTIMIZE TABLE`), deletes nothing and prints the rows before and after. It works **with the module `ai` turned off** too (it is maintenance of a table that exists). Since 2.1m the damage is found for you: `npm run doctor` checks the index (it takes a word of each of the newest chunks and looks for that same chunk with `MATCH ... AGAINST`; a chunk that is not found by its own word means the index is damaged, even if the old ones are found) and prints the exact command; the server writes the same warning at start without stopping; and the setup of jest (`test/support/globalSetupDb.ts`) repairs the index of the **test databases** (integration and e2e, only the ones of the test settings) when it is damaged, so a hard stop of the MariaDB of the tests does not break `Rag`, `Embeddings` nor `Journey`.

**`SemanticMatcher`.** `match(requirements, evidence, context)` uses cosine similarity when embeddings are on, or the part of the requirement's words found in the evidence when they are off. Each mode has its own thresholds. `calibrate(examples)` tries the cut points that best separate labelled examples and returns the pair and its accuracy; it does not write the config.

## 4. Why it was built this way

- **Exact vector search in SQL, not an ANN index** ([ADR 0012](../adr/0012-exact-vector-search.md)). A `VECTOR(N)` column fixes the dimension (a new model with another size would not fit), and an HNSW index applies the `WHERE` after walking the graph: a search inside one organization could return fewer than `k` results. Filtering first with a B-tree and then comparing exactly gives exact, isolated results. The cost: time grows with the rows of one scope. For hundreds of thousands of chunks per scope, a per-model index would be the next step.
- **Hybrid search with RRF.** Words find names and codes that vectors miss; vectors find paraphrases that words miss. RRF merges them without comparing different scales.
- **Local by default.** The texts of your users stay on your server and cost nothing per call. `ai` exists, but with a loud warning.
- **Optional dependencies** ([ADR 0020](../adr/0020-optional-dependencies.md)): the 300 MB runtime is only needed by who chooses `local`.
- **Hash-pinned downloads.** A model file is code that runs on your server; the download checks the SHA-256 of the pinned commit.
- **`rag` depends only on `queue`.** Documents and keyword search do not need AI; only `/rag/ask` does and answers 503 without it.

## 5. What it protects

- **Tenant and owner isolation.** Documents, chunks and vectors are tenant entities and each query filters by owner and collection; organization A never reaches the chunks of B (tested, also for the same user and collection).
- **No invented citations.** The code removes citations that do not exist; no sources means no model call.
- **No mixed vector spaces.** Vectors of two models, or two dimensions, are never compared (`WHERE model, dimensions`).
- **Privacy.** The account export includes the documents; erasing the account deletes documents, chunks and vectors.
- **Money.** The `ai` provider goes through `AIClient`, so embeddings are accounted in `ai_usage` and charged as AI credits. The `local` and `fake` providers cost nothing.
- **Common mistake avoided:** a FULLTEXT query on words that are in every row (IDF 0) returns nothing, so the vectors cover that case; and changing the embedding model silently, leaving old vectors that cannot be compared.

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/unit/AIRag.test.ts` | `fuses rankings with Reciprocal Rank Fusion: found by both = first, and it says by which searches`; `a bigger k weighs the top positions less`; `builds a grounded prompt with numbered sources and checks the citations in code`. |
| `test/unit/Embeddings.test.ts` | `the provider "ai" warns that the texts leave the server and spend tokens`; `local needs its two packages and the files of its model...`; `describe: the download of the model is pinned` (SHA-256 checks). |
| `test/unit/SemanticMatcher.test.ts` | `answers covers, partial or missing with the score of the best evidence`; `describe: calibrateThresholds`. |
| `test/integration/Rag.test.ts` | `hybrid: the vectors and the keywords merged with Reciprocal Rank Fusion...`; `a new model re-indexes by the queue...`; `rag rebuild-fulltext: rebuilds the FULLTEXT index, loses no row...`; `multi-tenant: the organization A never reaches the chunks nor the vectors of B...`. |
| `test/integration/Vector.test.ts` | `detects the vector support of the server`. |
| `test/e2e/Rag.e2e.test.ts` | `a document is queued, a job indexes it, the same text again does nothing...`; `searches and questions keep to the documents of the user, and the answer cites its sources`; the text and the original file of a source, and 404 for another person (3.1.27). |
| `test/e2e/RagSpaces.e2e.test.ts` | Who reads, changes and downloads a source in a company and in an agency, and what stays in the audit log. |
| `test/e2e/Embeddings.e2e.test.ts` | The warning at start, `the admin sees the model, that the texts leave the server, and the progress`, and `a hot change of the provider re-indexes by the queue`. |
| `test/unit/LocalEmbeddingsSmoke.test.ts` | Opt-in real-model test (`TENSHI_EMBEDDINGS_REAL_TESTS=1`): same-meaning sentences in two languages end up closer than other topics. Off by default. |

## 7. For interviews

**Q:** What is RRF and why use it?
**A:** Reciprocal Rank Fusion merges ranked lists by position: `sum(1 / (k + position))`. In Tenshi it merges the vector list and the FULLTEXT list. Their scores have different scales, but positions are comparable, and an item found by both rises to the top.

**Q:** Why not an HNSW vector index?
**A:** The filter by organization, owner and model would run after the index walk, so a small tenant could get fewer than `k` results, and the column dimension would be fixed. Tenshi filters first and compares exactly. It is linear in the scope size, which is fine for thousands of chunks.

**Q:** What happens if you change the embedding model?
**A:** Old and new vectors cannot be compared. Tenshi marks the new model `indexing`, enqueues one re-index job, searches use only the active model meanwhile (the rest is found by words), and old vectors are deleted when the job ends.

**Q:** How do you prevent a RAG answer from inventing sources?
**A:** The prompt has numbered sources, and the code keeps only the `[n]` citations that exist. `grounded` is true only with a real citation, and with no fragments the model is not even called.

**Q:** Why is the `ai` embeddings provider dangerous?
**A:** Every text goes to an external vendor and spends tokens and credits. Tenshi defaults to a local ONNX model and prints a warning at start (and in `/embeddings/status`) when `ai` is chosen.

## 8. Try it yourself

See what the download would do, without downloading anything:

```bash
npm run embeddings:download
```

Observe: it prints the model, source, license, size and folder, then `Nothing was downloaded: run it again with -- --yes`. Only `npm run embeddings:download -- --yes` downloads (about 240 MB, with SHA-256 checks).

Then run the pure-function tests of the fusion and the matcher (no database):

```bash
npx jest test/unit/AIRag.test.ts test/unit/SemanticMatcher.test.ts
```

Observe in `fuses rankings with Reciprocal Rank Fusion` how an item found by both lists wins, and in `calibrateThresholds` how the cut points are chosen from labelled examples.

---
**Previous:** [AI and agents](ai-and-agents.md) · **Next:** [Guardrails (OWASP LLM Top 10)](guardrails.md) · **Index:** [Documentation index](../README.md)
