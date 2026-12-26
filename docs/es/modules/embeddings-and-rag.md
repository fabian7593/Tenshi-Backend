# Embeddings, RAG y coincidencia semántica

> **Módulos cubiertos:** `embeddings`, `rag`, `semantic`, `vector`
> **Nivel:** avanzado  ·  **Tiempo de lectura:** 15 min
> English: [original](../../en/modules/embeddings-and-rag.md)

## Contenido

- [1. Qué es y para qué sirve](#1-qué-es-y-para-qué-sirve)
- [2. Un ejemplo pequeño y completo](#2-un-ejemplo-pequeño-y-completo)
- [3. Cómo funciona por dentro](#3-cómo-funciona-por-dentro)
- [4. Por qué se hizo así](#4-por-qué-se-hizo-así)
- [5. Qué protege](#5-qué-protege)
- [6. Estudia las pruebas](#6-estudia-las-pruebas)
- [7. Para entrevistas](#7-para-entrevistas)
- [8. Pruébalo tú](#8-pruébalo-tú)

## 1. Qué es y para qué sirve

Un **embedding** convierte un texto en una lista de números (un vector) para que los textos con un significado parecido queden cerca unos de otros. **RAG** (retrieval-augmented generation, generación aumentada con búsqueda) usa esto: guardas documentos, buscas los más cercanos a una pregunta y le das al modelo solo esos pedazos para que responda con **citas** en lugar de inventar.

Cuatro módulos trabajan juntos:

| Módulo | Qué te da |
|---|---|
| `vector` | Soporte para los vectores de MariaDB 11.7+, o de PostgreSQL con pgvector (se comprueba al arrancar). MySQL y SQL Server no tienen: ahí el RAG busca por palabras ([qué base de datos](../DATABASES.md)). |
| `embeddings` | Convierte texto en vectores (modelo local, proveedor de IA o falso), los guarda junto con su modelo y los vuelve a indexar cuando el modelo cambia. |
| `rag` | Documentos, fragmentos («chunks»), búsqueda híbrida (palabras + significado) y respuestas con citas. |
| `semantic` | Un módulo de ejemplo pequeño: notas encontradas por vector. La clase `SemanticMatcher` (en `tenshi/matching`) compara requisitos con evidencia. |

## 2. Un ejemplo pequeño y completo

Las respuestas de abajo se produjeron con los embeddings **fake** (vectores «hashing» deterministas, sin red y sin descargar modelos), así que todo corre sin conexión.

**Paso 1: guarda un documento.** Responde enseguida `queued` (en cola): indexar es un trabajo («job») de la cola.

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

| Campo | Significado |
|---|---|
| `source` + `collection` | Identidad del documento para su dueño. La misma fuente otra vez actualiza el mismo documento. |
| `status` | `queued`, `indexing`, `indexed` o `failed` (`error_message` dice por qué). |
| `revision` | Sube cuando el texto cambia. El mismo texto otra vez no hace nada. |
| `chunk_count` | Pedazos en que se dividió el texto (0 hasta que se indexa). |

Más tarde `GET /rag/documents/185` muestra `"status": "indexed"`, `"chunk_count": 1` y un `indexed_date`. (Guardé dos documentos cortos más, `office.md` y `shipping.md`, en la misma colección.)

**Paso 2: busca.** `POST /rag/search` encuentra los pedazos más cercanos a la consulta, sin llamar a ningún modelo:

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

| Campo | Significado |
|---|---|
| `mode` | `hybrid` (vectores + palabras) cuando el módulo `embeddings` está activo, `keywords` cuando está apagado. |
| `matched_by` | Qué búsquedas encontraron este pedazo. Que lo encuentren las dos es una señal fuerte. |
| `score` | El puntaje **RRF** (ver abajo), no un coseno. Solo importa el orden. |

Con el módulo `embeddings` apagado la misma petición responde `"mode": "keywords"`, y `matched_by` es `["keywords"]` con un puntaje FULLTEXT como `4.749...` para `refunds.md`. El RAG funciona en los dos modos.

**Paso 3: pregunta.** `POST /rag/ask` busca, le da los pedazos numerados al modelo y comprueba las citas en el código. (Aquí el modelo falso responde un texto fijo; uno real escribe el suyo.)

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

| Campo | Significado |
|---|---|
| `grounded` | `true` solo cuando la respuesta cita al menos una fuente real. |
| `citations` | Solo las marcas `[n]` de la respuesta que existen en las fuentes. Un `[7]` inventado se descarta. |
| `sources` | Todo lo que se le dio al modelo, con su puntaje. |

Cuando no se encuentra nada (una pregunta sobre un «parking lot» en una colección vacía) la respuesta es `"answer": "I could not find anything about that in the documents."`, `"grounded": false`, `citations` y `sources` vacías, y **no se llama al modelo** (`usage` todo en ceros).

**Paso 4: mira el estado de los embeddings (admin).** `GET /embeddings/status`:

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

| Campo | Significado |
|---|---|
| `sends_text_outside` | `true` con el proveedor `ai`: cada texto se envía a un proveedor de IA. |
| `warning` | El texto de esa advertencia (null para `local` y `fake`). |
| `reindex.status` | `indexing`, `active`, `superseded` o `failed`. `percent` es el avance. |
| `vectors` | Cuántos vectores del modelo activo existen. |

**Paso 5: el «semantic matcher»** (código, no una ruta). Dice qué tan bien cubre una evidencia cada requisito:

```ts
const matcher = new SemanticMatcher();   // embeddings si el módulo está activo, si no palabras clave
const results = await matcher.match(
  ["Refund within 30 days", "Speaks Japanese"],
  ["You can ask for a refund within 30 days of the purchase.", "Orders are sent in 2 days."],
  { purpose: "docs:match", userId });
```

Resultado real con los embeddings fake (`mode: "embeddings"`, umbrales `covers 0.75`, `partial 0.5`):

```json
[
  { "requirement": "Refund within 30 days", "verdict": "partial", "score": 0.6666666666666666,
    "evidence": "You can ask for a refund within 30 days of the purchase.", "evidenceIndex": 0 },
  { "requirement": "Speaks Japanese", "verdict": "missing", "score": 0,
    "evidence": "You can ask for a refund within 30 days of the purchase.", "evidenceIndex": 0 }
]
```

`verdict` es `covers`, `partial` o `missing`; `score` es la similitud coseno de la mejor evidencia (una negativa cuenta como 0). Los vectores fake solo comparten palabras, así que el puntaje es más bajo de lo que daría un modelo real: los umbrales dependen del modelo.

## 3. Cómo funciona por dentro

**Ingesta**

```mermaid
flowchart LR
    A[POST /rag/documents] --> B[transacción: bloquea la fila, hash, revisión]
    B --> C[job rag.ingest]
    C --> D[TextChunker: 800 caracteres, 100 repetidos]
    D --> E{¿embeddings activados?}
    E -- sí --> F[IEmbedder.embed de los fragmentos]
    E -- no --> G[solo fragmentos]
    F --> H[transacción: reemplaza fragmentos + vectores]
    G --> H
    H --> I[estado indexed]
```

1. La ruta valida (`source` + `text`, o el `extraction_id` de una extracción de texto terminada), guarda la fila en una transacción con la fila bloqueada y encola `rag.ingest` con la llave `<doc>:<revision>`. Dos peticiones idénticas a la vez dan un solo documento.
2. El job corre dentro de la organización del documento. Divide el texto con `TextChunker` (`AI.RAG.CHUNK_SIZE` 800, `CHUNK_OVERLAP` 100), calcula los embeddings de los fragmentos **antes** de la transacción y luego reemplaza fragmentos y vectores en una sola transacción. Un job de una revisión vieja no hace nada.
3. Errores: la cola reintenta; después del último intento el documento queda en `failed` con la razón.

**Búsqueda híbrida y RRF.** Con los embeddings activos, `RagService.search` hace dos búsquedas: los vectores más cercanos (`VEC_DISTANCE_COSINE` exacto en SQL, filtrado por fuente, modelo, dimensiones, dueño/colección y tenant) y una búsqueda por palabras sobre los términos de búsqueda (sin palabras vacías): `FULLTEXT` (`MATCH ... AGAINST`) en MariaDB y MySQL, la búsqueda de texto de PostgreSQL, o cuántas de las palabras tiene cada trozo en SQL Server. Luego une las dos listas ordenadas con **Reciprocal Rank Fusion** ([RRF](../GLOSSARY.md#rrf)):

```
score(chunk) = suma sobre las listas de 1 / (k + posición)     k = AI.RAG.RRF_K (60)
```

Un fragmento que es el primero en las dos listas obtiene `1/61 + 1/61 = 0.0328`, exactamente el primer puntaje de la respuesta de arriba. RRF no necesita una escala común: los puntajes de coseno y de FULLTEXT no se pueden sumar, pero las posiciones sí.

**Respuestas con citas.** `GroundedPrompt` numera las fuentes, le dice al modelo que use solo esas y después el código se queda solo con los `[n]` que existen. Sin fragmentos no hay llamada al modelo. Configura `AI.RAG.TOP_K` (4) y `AI.RAG.REQUIRE_CITATIONS` (true).

**Embedders (Adapter + Factory).** `IEmbedder` con tres adaptadores («Adapter»), elegidos con `EMBEDDINGS.PROVIDER`:

| Proveedor | Adónde va el texto | Necesita |
|---|---|---|
| `local` (por defecto) | Se queda en tu servidor. Un modelo ONNX multilingüe corre dentro de Node (`onnxruntime-node`, tokenizador en JS puro). | Los archivos del modelo: ejecuta `npm run embeddings:download` (unos 240 MB, Apache-2.0). |
| `ai` | **Se envía al proveedor de IA** de `EMBEDDINGS.AI_PROFILE` y **gasta tokens y créditos de IA**. Se imprime una advertencia al arrancar y se muestra en `GET /embeddings/status`. | El módulo `ai`. |
| `fake` | A ningún lado. Vectores hashing deterministas. | Nada. La protección de producción lo rechaza. |

**Otra vez la advertencia de costo:** con `ai`, indexar 10.000 fragmentos significa 10.000 textos enviados a un proveedor y cobrados. Con `local` solo cuesta CPU.

**El modelo local.** `npm run embeddings:download` sin opciones solo imprime lo que descargaría (nombre del modelo, origen, tamaño, licencia, carpeta). Con `-- --yes` descarga los archivos en `EMBEDDINGS.LOCAL.PATH` usando archivos `.part`. El modelo está fijado a un commit y se comprueba el SHA-256 de cada archivo: un archivo con otro hash se borra y la descarga falla. Si arrancas con `local` y faltan el modelo o los dos paquetes, **el arranque se detiene** con un mensaje que dice qué hacer (nunca descarga por sí solo). `onnxruntime-node` es una dependencia opcional ([ADR 0020](../adr/0020-optional-dependencies.md)); `npm ci --omit=optional` la salta.

**Cada vector conoce su modelo.** `embedding_vectors` guarda `model`, `dimensions` y el vector como binario float32. Cuando cambias el modelo (una recarga de config en caliente, o un reinicio), `syncActiveModel()` crea la fila del modelo nuevo como `indexing`, marca los anteriores como `superseded` y encola `embeddings.reindex` una sola vez, aunque haya varios procesos. El job calcula embeddings solo de lo que no tiene vector del modelo nuevo, guarda un cursor y al final borra los vectores viejos. Mientras corre, las búsquedas usan solo el modelo activo y el resto se encuentra por palabras. `POST /embeddings/reindex` inicia uno a mano (409 si ya hay uno corriendo).

**Rutas**

| Ruta | Permiso | Notas |
|---|---|---|
| `POST /rag/documents`, `GET /rag/documents`, `GET /rag/documents/:id`, `DELETE /rag/documents/:id` | `rag.create`, `rag.get_all`, `rag.get_by_id`, `rag.delete` (admin, client) | Las fuentes del espacio (ver abajo): en modo simple, cada usuario las suyas y un admin todas; en multiempresa, las de la empresa, y agregar o borrar pide además `rag.manage`. Auditado: `rag_document.ingested`, `rag_document.deleted`. |
| `GET /rag/documents/:id/versions`, `PATCH /rag/documents/:id`, `GET /rag/shared` | `rag.get_by_id`, `rag.manage` (admin, dueño), `rag.get_all` | Las versiones de una fuente; una agencia comparte una fuente con sus espacios de cliente; lo que la agencia comparte (3.1.8). |
| `GET /rag/documents/:id/text` (3.1.27) | `rag.get_by_id` | Lo que la IA lee de una fuente, para mostrarlo en la pantalla. Sin créditos. |
| `GET /rag/documents/:id/file` (3.1.27) | `rag.get_by_id`; en multiempresa también `rag.download` (admin, dueño) | El archivo mismo. Auditado: `rag_document.downloaded`. |
| `POST /rag/search` (`rag.get_all`), `POST /rag/ask` (`rag.create`, llama a un modelo) | `rag.get_all`, `rag.create` | Siempre sobre el espacio de la petición (la persona, o la empresa), más lo que comparte su agencia. `/rag/ask` responde 503 si el módulo `ai` está apagado. Comparte `AI.RATE_LIMIT`. |
| `GET /embeddings/status`, `POST /embeddings/reindex` | `embeddings.read`, `embeddings.reindex` (admin) | El reindex se audita como `embeddings.reindex_started`. |

**Fuentes de cada espacio (3.1.8).** Los documentos del RAG son las fuentes de un *espacio*: el mismo dueño que la billetera de créditos, así que no hay nada nuevo que configurar.

| Forma del SaaS | De quién son | Quién las lee | Quién las cambia |
|---|---|---|---|
| Sin empresas (modo simple) | De cada persona | Solo esa persona (un admin lista, lee y borra todas) | Esa persona (`rag.create`, `rag.delete`) |
| Por empresa (multiempresa) | De la empresa | Cada miembro con `rag.get_all` | Quien además tiene `rag.manage` (admin y dueño por defecto) |
| Agencia (`TENANCY.SUB_ACCOUNTS`) | De la agencia, y de cada espacio de cliente por separado | Cada uno las suyas; un espacio de cliente también lee, en solo lectura, lo que su agencia comparte | Cada uno las suyas; solo la agencia comparte |

- Un texto nuevo para la misma fuente es una **versión**: `GET /rag/documents/:id/versions` dice quién agregó cada una y cuándo. Solo se guarda y se busca el texto vigente. `uploaded_by` en un documento es quién agregó su versión vigente; en `GET /rag/documents`, `uploaded_by_name` es su nombre (3.1.17).
- La agencia comparte con `PATCH /rag/documents/:id` y `{ "shared_with_clients": true }` (`rag.manage`, auditado como `rag_document.sharing_changed`). Los espacios de cliente que todavía son suyos (no entregados) encuentran esa fuente en `/rag/search` y `/rag/ask` con `from_agency: true`, la ven en `GET /rag/shared`, la abren y leen sus versiones. Nunca la cambian, la borran ni la comparten, y nunca ven quién de la agencia la agregó. Lo que no es una agencia responde 409.
- Pasar la plataforma de un modo a otro (`tenancy:to-multi`, `tenancy:to-single`) le da a cada fuente el espacio del modo nuevo: a su empresa, o de vuelta a la persona que la agregó. Volver atrás lo deshace.
- Borrar una cuenta borra las fuentes de su propio espacio. En una empresa las fuentes se quedan; solo se olvida quién las agregó.

```bash
# La agencia comparte la fuente 42 con sus espacios de cliente
curl -X PATCH https://api.example.com/rag/documents/42 \
  -H "Authorization: Bearer $TOKEN" -H "x-api-key: $API_KEY" \
  -H "Content-Type: application/json" -d '{"shared_with_clients": true}'
```

**Ver una fuente, y descargarla (3.1.27).** Una respuesta cita `policy.pdf`, y la persona quiere comprobarlo:

```bash
curl https://api.example.com/rag/documents/42/text -H "Authorization: Bearer $TOKEN" -H "x-api-key: $API_KEY"
# → { "data": { "source": "policy.pdf", "kind": "pdf", "text": "Refunds take 30 days...", "cut": false, "can_download": true } }
curl -OJ https://api.example.com/rag/documents/42/file -H "Authorization: Bearer $TOKEN" -H "x-api-key: $API_KEY"
```

- **Leer** es para todos los que pueden leer la fuente. `text` es lo que la IA lee de ella, como máximo 100.000 caracteres (`cut: true`: el archivo tiene más); `kind` es `pdf`, `docx` o `text`.
- **Descargar** da el PDF o el Word original mientras el almacenamiento lo tenga, o su texto como `.txt`. En una empresa pide además `rag.download`, que tienen el admin y el dueño: leer una página en la pantalla no es lo mismo que llevarse el contrato entero. Dáselo a otro rol en la pantalla de roles. Sin él, `403`, y `can_download: false` le dice a la pantalla que esconda el botón.
- Una fuente que comparte una agencia la leen sus espacios de cliente, y solo la agencia la descarga.
- Cada descarga de una fuente queda en la auditoría, con quién y cuándo (`rag_document.downloaded`).
- Los adjuntos de una conversación tienen las mismas dos rutas, solo para el dueño de la conversación ([IA y agentes](ai-and-agents.md)).

**¿Cuál elijo?**

| Quieres | Haz esto |
|---|---|
| Que cada persona guarde notas privadas | Sin empresas (modo simple): las fuentes de cada persona son suyas. |
| Que un equipo comparta una base de conocimiento y unos pocos la cuiden | Por empresa: da `rag.manage` solo a quienes la cuidan. |
| Que una agencia les dé a todos sus clientes los mismos documentos base (una guía de estilo, los términos) | Agencia: comparte esas fuentes; cada cliente agrega las suyas encima. |
| Que el equipo lea los documentos, pero nadie se lleve los archivos | Deja `rag.download` solo en el dueño y el admin (lo de fábrica). |
| Que todos en la empresa puedan llevarse los archivos | Dale `rag.download` a su rol. |
| Que un cliente no vea un borrador de la agencia | No lo compartas, o deja de compartirlo: termina al instante. |

**Límites de las fuentes (3.1.9).** Un plan dice cuánto guarda un espacio, con dos límites de plan que edita quien administra los planes:

| Límite de plan | Qué cuenta | Al pasarlo |
|---|---|---|
| `rag.documents` | Las fuentes del espacio (no borradas) | `402` con `reason: "rag_limit"`, `metric`, `limit`, `used`, `plan`, `upgrade_available` |
| `rag.storage_mb` | El texto que guardan, en MB (1 MB = 1 048 576 caracteres) | lo mismo |

- Un plan sin alguno de ellos no tiene ese límite; sin el módulo `billing` no hay ninguno. Se revisan al agregar o reemplazar una fuente (un reemplazo que no crece siempre pasa). Un plan con un límite menor no borra nada: solo frena las fuentes nuevas hasta que quepan.
- Los dos cuentan lo que existe ahora, en los dos modos, así que `GET /me/usage` los muestra tal como están.
- Los adjuntos de una conversación nunca cuentan (mira [ai-and-agents](ai-and-agents.md), 3.1.9). Un archivo lo limita `uploads.max_file_mb` y el texto de un documento `AI.LIMITS.MAX_DOCUMENT_CHARS`.
- `GET /rag/limits?chars=12000` muestra todo **antes** de subir: `documents` y `storage_mb` (`used`, `limit`), `max_file_mb`, `max_document_chars` e `index_credits`, más o menos cuántos créditos cuesta indexar ese texto (`0` con embeddings locales).

**¿Cuál elijo? (límites de las fuentes)**

| Tu SaaS | Pon | Por qué |
|---|---|---|
| Plan gratis para probar | `rag.documents` 5, `rag.storage_mb` 1 | alcanza para ver respuestas con citas, no para reemplazar un plan de pago |
| Planes de pago | sube los dos con el precio | el texto guardado y sus vectores son lo que te cuestan las fuentes |
| Un solo plan, pocos clientes | sin límite | nada que explicar; `AI.LIMITS.MAX_DOCUMENT_CHARS` igual limita un documento |
**Configuración** (ver [CONFIGURATION.md](../CONFIGURATION.md)): `MODULES.vector`, `MODULES.embeddings` (apagado por defecto; depende de `vector` y `queue`), `MODULES.rag` (activo), `EMBEDDINGS.PROVIDER` (`local`), `EMBEDDINGS.BATCH_SIZE` (32), `EMBEDDINGS.LOCAL.*` (modelo, ruta, 384 dimensiones, 128 tokens), `VECTOR.DIMENSIONS` (384), `AI.RAG.*` y `MATCHER.PROFILES.<name>.EMBEDDINGS|KEYWORDS.{COVERS, PARTIAL}` para los umbrales del matcher.

**CLI de mantenimiento.** Después de un apagado brusco de MariaDB el índice FULLTEXT puede no encontrar nada aunque las filas estén ahí. `npm run rag:rebuild-fulltext` lo reconstruye (`OPTIMIZE TABLE`), no borra nada e imprime las filas antes y después. Funciona también **con el módulo `ai` apagado** (es mantenimiento de una tabla que existe). Desde la 2.1m el daño se encuentra solo: `npm run doctor` revisa el índice (toma una palabra de cada uno de los chunks más nuevos y busca ese mismo chunk con `MATCH ... AGAINST`; un chunk que no se encuentra por su propia palabra significa que el índice está dañado, aunque los viejos sí se encuentren) e imprime el comando exacto; el servidor escribe el mismo aviso al arrancar sin detenerse; y el setup de jest (`test/support/globalSetupDb.ts`) repara el índice de las **bases de prueba** (integración y e2e, solo las de la configuración de pruebas) cuando está dañado, así que un apagado brusco de la MariaDB de pruebas no rompe `Rag`, `Embeddings` ni `Journey`.

**`SemanticMatcher`.** `match(requirements, evidence, context)` usa la similitud coseno cuando los embeddings están activos, o la parte de las palabras del requisito que aparece en la evidencia cuando están apagados. Cada modo tiene sus propios umbrales. `calibrate(examples)` prueba los puntos de corte que mejor separan ejemplos etiquetados y devuelve el par y su exactitud; no escribe la config.

## 4. Por qué se hizo así

- **Búsqueda vectorial exacta en SQL, no un índice ANN** ([ADR 0012](../adr/0012-exact-vector-search.md)). Una columna `VECTOR(N)` fija la dimensión (un modelo nuevo con otro tamaño no cabría), y un índice HNSW aplica el `WHERE` después de recorrer el grafo: una búsqueda dentro de una organización podría devolver menos de `k` resultados. Filtrar primero con un B-tree y luego comparar de forma exacta da resultados exactos y aislados. El costo: el tiempo crece con las filas de un ámbito. Para cientos de miles de fragmentos por ámbito, el siguiente paso sería un índice por modelo.
- **Búsqueda híbrida con RRF.** Las palabras encuentran nombres y códigos que los vectores no ven; los vectores encuentran paráfrasis que las palabras no ven. RRF las une sin comparar escalas distintas.
- **Local por defecto.** Los textos de tus usuarios se quedan en tu servidor y no cuestan nada por llamada. `ai` existe, pero con una advertencia bien visible.
- **Dependencias opcionales** ([ADR 0020](../adr/0020-optional-dependencies.md)): el runtime de 300 MB solo lo necesita quien elige `local`.
- **Descargas fijadas por hash.** Un archivo de modelo es código que corre en tu servidor; la descarga comprueba el SHA-256 del commit fijado.
- **`rag` depende solo de `queue`.** Los documentos y la búsqueda por palabras no necesitan IA; solo `/rag/ask` la necesita y responde 503 sin ella.

## 5. Qué protege

- **Aislamiento por tenant y por dueño.** Los documentos, fragmentos y vectores son entidades del tenant y cada consulta filtra por dueño y colección; la organización A nunca llega a los fragmentos de B (probado, también para el mismo usuario y la misma colección).
- **Sin citas inventadas.** El código elimina las citas que no existen; sin fuentes no hay llamada al modelo.
- **Sin espacios vectoriales mezclados.** Nunca se comparan vectores de dos modelos o de dos dimensiones (`WHERE model, dimensions`).
- **Privacidad.** La exportación de la cuenta incluye los documentos; borrar la cuenta borra documentos, fragmentos y vectores.
- **Dinero.** El proveedor `ai` pasa por `AIClient`, así que los embeddings se registran en `ai_usage` y se cobran como créditos de IA. Los proveedores `local` y `fake` no cuestan nada.
- **Errores comunes que evita:** una consulta FULLTEXT con palabras que están en todas las filas (IDF 0) no devuelve nada, así que los vectores cubren ese caso; y cambiar el modelo de embeddings en silencio, dejando vectores viejos que no se pueden comparar.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/AIRag.test.ts` | `fuses rankings with Reciprocal Rank Fusion: found by both = first, and it says by which searches`; `a bigger k weighs the top positions less`; `builds a grounded prompt with numbered sources and checks the citations in code`. |
| `test/unit/Embeddings.test.ts` | `the provider "ai" warns that the texts leave the server and spend tokens`; `local needs its two packages and the files of its model...`; `describe: the download of the model is pinned` (comprobaciones SHA-256). |
| `test/unit/SemanticMatcher.test.ts` | `answers covers, partial or missing with the score of the best evidence`; `describe: calibrateThresholds`. |
| `test/integration/Rag.test.ts` | `hybrid: the vectors and the keywords merged with Reciprocal Rank Fusion...`; `a new model re-indexes by the queue...`; `rag rebuild-fulltext: rebuilds the FULLTEXT index, loses no row...`; `multi-tenant: the organization A never reaches the chunks nor the vectors of B...`. |
| `test/integration/Vector.test.ts` | `detects the vector support of the server`. |
| `test/e2e/Rag.e2e.test.ts` | `a document is queued, a job indexes it, the same text again does nothing...`; `searches and questions keep to the documents of the user, and the answer cites its sources`; el texto y el archivo original de una fuente, y 404 para otra persona (3.1.27). |
| `test/e2e/RagSpaces.e2e.test.ts` | Quién lee, cambia y descarga una fuente en una empresa y en una agencia, y qué queda en la auditoría. |
| `test/e2e/Embeddings.e2e.test.ts` | La advertencia al arrancar, `the admin sees the model, that the texts leave the server, and the progress`, y `a hot change of the provider re-indexes by the queue`. |
| `test/unit/LocalEmbeddingsSmoke.test.ts` | Prueba opcional con el modelo real (`TENSHI_EMBEDDINGS_REAL_TESTS=1`): frases con el mismo significado en dos idiomas quedan más cerca que las de otros temas. Apagada por defecto. |

## 7. Para entrevistas

**P:** ¿Qué es RRF y por qué usarlo?
**R:** Reciprocal Rank Fusion une listas ordenadas por posición: `sum(1 / (k + position))`. En Tenshi une la lista de vectores y la de FULLTEXT. Sus puntajes tienen escalas distintas, pero las posiciones sí se pueden comparar, y un elemento encontrado por las dos sube a la cima.

**P:** ¿Por qué no un índice vectorial HNSW?
**R:** El filtro por organización, dueño y modelo correría después de recorrer el índice, así que un tenant pequeño podría recibir menos de `k` resultados, y la dimensión de la columna quedaría fija. Tenshi filtra primero y compara de forma exacta. Es lineal en el tamaño del ámbito, lo cual está bien para miles de fragmentos.

**P:** ¿Qué pasa si cambias el modelo de embeddings?
**R:** Los vectores viejos y los nuevos no se pueden comparar. Tenshi marca el modelo nuevo como `indexing`, encola un solo job de reindexado, mientras tanto las búsquedas usan solo el modelo activo (el resto se encuentra por palabras) y los vectores viejos se borran cuando el job termina.

**P:** ¿Cómo evitas que una respuesta RAG invente fuentes?
**R:** El prompt tiene fuentes numeradas y el código se queda solo con las citas `[n]` que existen. `grounded` es true solo con una cita real, y sin fragmentos ni siquiera se llama al modelo.

**P:** ¿Por qué es peligroso el proveedor de embeddings `ai`?
**R:** Cada texto va a un proveedor externo y gasta tokens y créditos. Tenshi usa por defecto un modelo ONNX local e imprime una advertencia al arrancar (y en `/embeddings/status`) cuando se elige `ai`.

## 8. Pruébalo tú

Mira qué haría la descarga, sin descargar nada:

```bash
npm run embeddings:download
```

Observa: imprime el modelo, el origen, la licencia, el tamaño y la carpeta, y luego `Nothing was downloaded: run it again with -- --yes`. Solo `npm run embeddings:download -- --yes` descarga (unos 240 MB, con comprobaciones SHA-256).

Después corre las pruebas de las funciones puras de la fusión y del matcher (sin base de datos):

```bash
npx jest test/unit/AIRag.test.ts test/unit/SemanticMatcher.test.ts
```

Observa en `fuses rankings with Reciprocal Rank Fusion` cómo gana un elemento encontrado por las dos listas, y en `calibrateThresholds` cómo se eligen los puntos de corte a partir de ejemplos etiquetados.

---
**Anterior:** [IA y agentes](ai-and-agents.md) · **Siguiente:** [Guardrails (OWASP LLM Top 10)](guardrails.md) · **Índice:** [Índice de la documentación](../README.md)
