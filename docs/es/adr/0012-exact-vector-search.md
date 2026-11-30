# 0012. Búsqueda vectorial exacta sobre BLOBs, sin índice vectorial

> English: [docs/en/adr/0012-exact-vector-search.md](../../en/adr/0012-exact-vector-search.md)

**Estado:** aceptada

## Contexto

RAG y la coincidencia semántica necesitan buscar los vecinos más cercanos entre «embeddings». MariaDB 11.7+ tiene un tipo de columna `VECTOR(N)` con un índice HNSW, y existen bases de datos vectoriales dedicadas. Tenshi atiende a muchos usuarios y organizaciones desde una sola base de datos, y cada búsqueda debe quedarse dentro del dueño, la colección, la organización y el modelo de embeddings.

## Decisión

- Los vectores se guardan como **BLOBs float32** en `embedding_vectors`, con un índice B-tree sobre origen, modelo y alcance. La búsqueda **filtra primero** (dueño, colección, organización, modelo) y después calcula la similitud de forma exacta (`tenshi/embeddings`, `tenshi/ai/rag`).
- RAG es **híbrido**: la búsqueda por palabras clave (FULLTEXT) y la búsqueda vectorial se combinan con **Reciprocal Rank Fusion** (`AI.RAG.RRF_K`, por defecto 60).
- El **modelo activo** es el de la configuración, no una fila de la base de datos. Cambiarlo reindexa en segundo plano (trabajo `embeddings.reindex`); los vectores viejos se borran cuando los nuevos están completos.
- El proveedor local usa `onnxruntime-node` y `@huggingface/tokenizers` (pequeños, con licencias permisivas), no el más grande `@huggingface/transformers`. El modelo recomendado se descarga desde un **commit fijado y con SHA-256**.
- El módulo `embeddings` viene apagado por defecto; el proveedor `ai` enviaría cada texto al proveedor de IA y gastaría créditos, y el arranque avisa de eso.

## Alternativas consideradas

- **`VECTOR(N)` con un índice HNSW.** La dimensión es fija por columna (un modelo nuevo con otra dimensión no cabe), y el índice aplica el filtro `WHERE` *después* de recorrer el grafo, así que una búsqueda para una organización entre muchas podría devolver menos de k resultados. La búsqueda exacta con el filtro primero es correcta y aislada.
- **Una base de datos vectorial dedicada.** Un servicio más que operar, proteger y mantener consistente con los tenants y los borrados.

## Consecuencias

- El costo crece **linealmente con las filas de un alcance**: es rápido con miles de fragmentos y lento con cientos de miles. Entonces un índice HNSW por modelo pasa a ser una mejora futura.
- `onnxruntime-node` es grande (cientos de MB) y por eso es una dependencia par opcional ([ADR 0020](0020-optional-dependencies.md)).
- Se aplican los límites de FULLTEXT (palabras de 3 o más letras, stopwords en inglés, sin stemming); después de un apagado brusco de MariaDB ejecuta `npm run tenshi rag rebuild-fulltext`.

## Guías y pruebas relacionadas

- [Embeddings, RAG y coincidencia semántica](../modules/embeddings-and-rag.md), [Guardrails](../modules/guardrails.md), [Multi-tenant](../modules/multi-tenant.md)
- `test/integration/Rag.test.ts`, `test/e2e/Rag.e2e.test.ts`, `test/e2e/Embeddings.e2e.test.ts`, `test/unit/Embeddings.test.ts`
