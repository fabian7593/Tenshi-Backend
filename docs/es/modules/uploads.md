# Subidas (tus), archivos e importaciones

> **Módulos cubiertos:** `uploads`, `document`
> **Nivel:** avanzado  ·  **Tiempo de lectura:** 16 min
> English: [original](../../en/modules/uploads.md)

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

Una subida normal envía el archivo completo en una sola petición. Si la conexión se cae al 95 % de un archivo de 2 GB, empiezas de nuevo. El módulo `uploads` implementa dentro de Tenshi el **protocolo tus** (un estándar abierto para subidas reanudables): el cliente envía el archivo **por partes**, y después de un corte pregunta «¿cuántos bytes tienes?» y continúa desde ahí.

Alrededor de ese núcleo, los módulos te dan: descargas con **Range** (reproductores de video, descargas reanudables), **URL firmadas** que funcionan sin token durante unos minutos, un **importador de CSV** con progreso y un reporte de las filas malas, y **extracción de texto** de archivos PDF y DOCX (para alimentar el [RAG](embeddings-and-rag.md)). El módulo `document` es donde termina por defecto una subida terminada (una fila de `documents` que apunta al archivo guardado).

## 2. Un ejemplo pequeño y completo

Todas las rutas necesitan un JWT y una API key, y el permiso `upload.create` (los clientes y los administradores lo tienen; una aplicación puede restringirlo).

**Paso 0. Pregúntale al servidor cómo subir.** El cliente lee el tamaño de las partes y el archivo más grande permitido para el plan del usuario:

```bash
curl http://localhost:3000/uploads/settings \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "chunk_size_bytes": 8388608,
    "chunk_size_mb": 8,
    "resumable_threshold_mb": 10,
    "max_file_bytes": 1073741824,
    "max_file_mb": 1024,
    "endpoint": "/uploads/files",
    "provider": "local"
  },
  "info": "Get Entries Successful"
}
```

| Campo | Significado |
|---|---|
| `chunk_size_mb` | Tamaño de cada parte que el cliente debe enviar (`UPLOADS.CHUNK_SIZE_MB`). |
| `resumable_threshold_mb` | Por debajo de este tamaño el cliente usa la subida normal de una sola petición; por encima, tus. |
| `max_file_mb` | El archivo más grande para este usuario (límite del plan `uploads.max_file_mb`, o si no `UPLOADS.DEFAULT_MAX_FILE_MB`). |
| `endpoint`, `provider` | Adónde enviar las peticiones tus, y dónde se guardan los archivos (`local` o `s3`). |

**Paso 1. Crea la subida** (archivo de demostración de 87 bytes; los valores de los metadatos van en base64):

```bash
curl -i -X POST http://localhost:3000/uploads/files \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Tus-Resumable: 1.0.0" -H "Upload-Length: 87" \
  -H "Upload-Metadata: filename cmVwb3J0LnR4dA==,filetype dGV4dC9wbGFpbg==,name TXkgcmVwb3J0"
```

```
HTTP/1.1 201 Created
Location: /uploads/files/b93ce671e04da111488270d2bf320384
Tus-Resumable: 1.0.0
```

El `Location` termina con el **id de tus** (`uploads/<32 hex>`).

**Paso 2. Envía los primeros 40 bytes**, y luego imagina que la conexión se cae:

```bash
curl -i -X PATCH http://localhost:3000/uploads/files/b93ce671e04da111488270d2bf320384 \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Tus-Resumable: 1.0.0" -H "Content-Type: application/offset+octet-stream" \
  -H "Upload-Offset: 0" --data-binary @first-40-bytes.bin
```

```
HTTP/1.1 204 No Content
Upload-Offset: 40
Tus-Resumable: 1.0.0
```

**Paso 3. Pregunta dónde vamos** (esto es la reanudación):

```bash
curl -i -I http://localhost:3000/uploads/files/b93ce671e04da111488270d2bf320384 \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Tus-Resumable: 1.0.0"
```

```
HTTP/1.1 200 OK
Upload-Offset: 40
Upload-Length: 87
Cache-Control: no-store
Tus-Resumable: 1.0.0
```

Una parte que empieza en el lugar equivocado se rechaza y nada cambia: un `PATCH` con `Upload-Offset: 10` responde `409 Upload-Offset conflict`. El cliente envía el resto desde el offset 40 y recibe `204` con `Upload-Offset: 87`. En la vida real no escribes esto a mano: usa `tus-js-client` o Uppy, que implementan exactamente este ciclo.

**Paso 4. Sigue el progreso** con `GET /uploads` (las mías) o `GET /uploads/:id`. A mitad de la subida:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    {
      "id": 2243,
      "upload_id": "b93ce671e04da111488270d2bf320384",
      "name": "report.txt",
      "content_type": "text/plain",
      "size": 87,
      "bytes_received": 40,
      "percent": 45.98,
      "status": "active",
      "checksum": null,
      "target": "document",
      "target_id": null,
      "error": null,
      "upload_url": "/uploads/files/b93ce671e04da111488270d2bf320384",
      "expires_at": "2026-12-01T00:15:30.000Z",
      "completed_at": null,
      "created_date": "2026-11-30T00:15:30.000Z"
    }
  ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
}
```

Cuando llega el último byte, `GET /uploads/2243` muestra `"bytes_received": 87`, `"percent": 100`, `"status": "complete"`, `"target": "document"`, `"target_id": "1473"` (el id de la nueva fila de `documents`) y `completed_at` lleno. `status` puede ser `active`, `paused`, `complete`, `expired` o `canceled`. `POST /uploads/:id/pause`, `/resume` y `/cancel` lo cambian (y quedan auditados); al pausar, la respuesta es el mismo objeto con `"status": "paused"`.

**Paso 5. Descarga con Range.** El archivo guardado se sirve con `GET /document/file?id=1473`. Un encabezado `Range` obtiene solo los bytes pedidos:

```
GET /document/file?id=1473
Range: bytes=0-4

HTTP/1.1 206 Partial Content
Accept-Ranges: bytes
Content-Range: bytes 0-4/87
Content-Length: 5
Content-Type: text/plain

Hello
```

Un rango más allá del final responde `416` con `Content-Range: bytes */87`. Sin `Range` la respuesta es `200` con `Accept-Ranges: bytes`.

**Paso 6. Una URL firmada** para un enlace que funciona unos minutos sin token (una etiqueta `<img>` o de video, o un enlace para enviar por correo). El permiso del documento se revisa cuando se **pide** la URL:

```bash
curl "http://localhost:3000/document/signed_url?id=1473" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "url": "http://localhost:3000/document/signed/MTQ3My4xNzk1OTk4NjMx.di-nxLltyHRLHfCMMDnWsEELBg0ufoeyRB_wHbMmmYQ",
    "expires_at": "2026-11-30T00:30:31.000Z"
  },
  "info": "Get Entry Successful"
}
```

Un `GET` a esa `url` devuelve el archivo con `200` (y admite `Range`) sin JWT y sin API key. Si se cambia un solo carácter del token, la respuesta es:

```json
{
  "status": { "id": 9, "message": "Forbidden", "http_code": 403 },
  "data": null,
  "info": "The download address is not valid"
}
```

Un token vencido también responde `403` (con «expired» en el mensaje). Con S3 la URL es una URL prefirmada de S3.

**Paso 7. Checksums.** El cliente puede agregar `Upload-Checksum: sha256 <base64>` a una parte. Si no coincide, no se guarda nada y la respuesta es `460 Checksum Mismatch`. Para el archivo completo, envía `checksum` (`sha256:<hex>`) en `Upload-Metadata`: se verifica al final (si está mal: el archivo se borra y la subida queda `canceled` con la razón). Si el cliente no envía ninguno, un job de la cola lo calcula más tarde.

**Paso 8. Importa un CSV con progreso.** La aplicación registra un importador una sola vez (Tenshi nunca conoce tu negocio):

```ts
import { registerCsvImporter } from "@TenshiJS/imports/CsvImporters";

registerCsvImporter({
    name: "contacts",
    columns: [
        { field: "code", header: "code", required: true },
        { field: "name", header: "name", aliases: ["title"], required: true },
        { field: "description", header: "description" },
    ],
    entity: Contact,        // cada fila buena se guarda con el repositorio (con la organización); o saveBatch(rows, manager)
});
```

Sube `contacts.csv` con tus, y luego inicia la importación con la subida: su **id de fila** (`2243` arriba) o el **id que le dio tus** (el final de su dirección, `b93ce671…`; desde 3.1.17, así un cliente que solo hizo la subida no necesita `GET /uploads`). `GET /imports/importers` lista los nombres (`["contacts"]`). Después:

```bash
curl -X POST http://localhost:3000/imports \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "importer": "contacts", "upload_id": 2246 }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 344, "importer": "contacts", "status": "queued", "percent": 0,
    "processed_rows": 0, "imported_rows": 0, "failed_rows": 0,
    "errors": [], "error": null, "started_at": null, "finished_at": null,
    "created_date": "2026-11-30T00:15:32.000Z"
  },
  "info": "Insert Entry Successful"
}
```

El trabajo es un job de la cola. Cuando termina, `GET /imports/344` (el archivo tenía una fila sin nombre):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 344,
    "importer": "contacts",
    "status": "completed",
    "percent": 100,
    "processed_rows": 4,
    "imported_rows": 3,
    "failed_rows": 1,
    "errors": [ { "line": 4, "errors": ["name is required"] } ],
    "error": null,
    "started_at": "2026-11-30T00:15:32.000Z",
    "finished_at": "2026-11-30T00:15:32.000Z",
    "created_date": "2026-11-30T00:15:32.000Z"
  },
  "info": "Get Entry Successful"
}
```

`line` cuenta las líneas del archivo, y la línea 1 es el encabezado. Una fila mala nunca detiene a las demás.

**Paso 8b. Los cuatro pasos de una pantalla de importación (fase 4).** Una pantalla importa en cuatro pasos: el archivo, las columnas, una revisión y la importación. El importador le da a cada columna un nombre que una persona lee y una línea de ayuda, un texto o uno por idioma (inglés cuando un idioma no tiene):

```ts
registerCsvImporter({
    name: "customers",
    label: { en: "customers", es: "clientes" },
    columns: [
        { field: "name", header: "name", label: { en: "Name", es: "Nombre" }, required: true },
        { field: "email", header: "email", aliases: ["mail"], label: "Email",
          hint: { en: "Where the invitation goes", es: "Adónde llega la invitación" } },
    ],
    entity: Customer,
});
```

- `GET /imports/importers/customers` lo da en el idioma de `Accept-Language`: su `label`, y cada columna con `field`, `header`, `aliases`, `label`, `hint` y `required`. Un nombre desconocido es un 404.
- **Los archivos que la gente tiene de verdad.** Lo que separa las columnas (coma, punto y coma, tabulador o `|`) se encuentra en la primera línea de cada archivo, y un archivo que no es UTF-8 se lee con las letras de Windows: el CSV de Excel en español o portugués (punto y coma, tildes de Windows) funciona tal cual. Un importador que solo acepta uno dice `delimiter: ";"`; `GET /imports/importers/:name` lo responde (`null`: cualquiera).
- Lo que está mal en una fila sale en el idioma de la persona (`Name is required`, `Falta Nombre`), y nunca con el mensaje de la base de datos: una fila repetida dice que ya existe una igual.
- `POST /imports/preview` con `{ "importer", "upload_id", "columns" }` **no guarda nada**. `columns` dice qué encabezado del archivo llena cada campo (`{ "email": "Mail" }`, y `""` deja fuera un campo opcional); vacío, cada campo toma la columna con su encabezado, uno de sus alias, o el nombre (`label`) que tiene en la pantalla, en cualquier idioma. Lee como máximo `UPLOADS.IMPORT_PREVIEW_ROWS` filas (`complete: false` cuando el archivo tiene más) y responde:

```json
{
  "headers": ["Name", "Mail"],
  "columns": [
    { "field": "name", "label": "Name", "required": true, "header": "Name" },
    { "field": "email", "label": "Email", "required": false, "header": "Mail" }
  ],
  "missing": [], "rows_checked": 4, "complete": true, "good_rows": 3, "failed_rows": 1,
  "problems": [ { "line": 4, "errors": ["name is required"] } ]
}
```

- `POST /imports` recibe las mismas `columns`; la importación las guarda (`columns`) junto con el nombre del archivo (`file_name`).
- `GET /imports/344/errors.csv` da las filas con errores tal como estaban en el archivo, con una columna más, `errors`, que dice qué está mal (UTF-8 con BOM, para que una hoja de cálculo lo abra bien; una celda que una hoja de cálculo ejecutaría como fórmula queda protegida). La persona corrige esas filas e importa ese archivo otra vez.
- Solo la persona que inició una importación, en la misma organización, recibe su revisión, sus conteos y sus filas con errores; cualquier otra recibe 404.
- La importación es una tarea de la persona: aparece en `GET /me/jobs` con el nombre del archivo como título y «120 agregadas, 3 con errores» como resultado ([Cola y trabajos](queue-and-jobs.md)). Una importación que falla por completo (el archivo no tiene ningún encabezado que el importador conozca, por ejemplo) es una tarea **fallida** con ese motivo.

**Paso 9. Texto de un PDF o DOCX.** `POST /extractions { "upload_id": <id de fila o id de tus> }` pone un job en la cola; después `GET /extractions/:id?text=true`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 399, "name": "invoice.pdf", "kind": "pdf", "status": "completed",
    "pages": 1, "characters": 19, "truncated": false, "error": null,
    "created_date": "2026-11-30T00:15:32.000Z",
    "text": "Invoice number 1234"
  },
  "info": "Get Entry Successful"
}
```

La lista `GET /extractions` nunca trae el `text`. En el código, `indexExtractedText()` le entrega el texto al `RagService`.

## 3. Cómo funciona por dentro

```mermaid
sequenceDiagram
    participant C as Cliente (tus-js-client / Uppy)
    participant T as TusServer (POST/HEAD/PATCH/DELETE)
    participant S as Almacenamiento (carpeta local o S3 multipart)
    participant U as tabla uploads
    participant G as Destino (por defecto: document)
    C->>T: POST create (Upload-Length, metadatos)
    T->>U: fila active, expires_at
    loop cada parte
        C->>T: PATCH parte + Upload-Offset (+ checksum)
        T->>S: escribe la parte
        T->>U: bytes_received, renueva expires_at
    end
    T->>G: último byte: corre el destino
    G-->>U: estado complete, target_id
```

**Capas.** `tenshi/uploads/TusServer.ts` envuelve los paquetes `@tus/server` con `@tus/file-store` (local) o `@tus/s3-store` (cuando `FILE_STORAGE.PROVIDER` es `s3`). **No hay un segundo servidor**: las rutas viven en la misma app de Express y pasan por el límite de peticiones («rate limit»), la API key y el JWT, y exigen `upload.create`. Toda petición sobre una subida existente debe venir del mismo usuario (de la misma organización en modo multi-tenant); si no, responde 404.

**Qué le agrega Tenshi a tus.**

- **La tabla `uploads`** (junto con `data_imports` y `text_extractions`): dueño, estado, `bytes_received`, `expires_at`, destino, checksum. En modo multi-tenant el dueño es la organización (`tenantEntities`).
- **Checksum de cada parte verificado por Tenshi:** los almacenes de tus 2 ya no verifican `Upload-Checksum`, así que Tenshi lee la parte en memoria (como máximo `2 x CHUNK_SIZE_MB`, y exige `Content-Length`), compara sha1/sha256/sha384/sha512/md5, y responde 460 **antes** de escribir un solo byte.
- **Límite del plan:** `uploads.max_file_mb` en `plan_limits`. Se revisa al crear (`413`) y en cada parte (por si el plan se bajó). `0` significa «no puede subir».
- **Limpieza:** el job de cron `tenshi:uploads-cleanup` (cada 15 minutos) elimina los pedazos de las subidas activas o pausadas que pasaron su `expires_at` y las marca `expired`. Nunca toca una `complete`. Cada parte recibida y cada `resume` renuevan la expiración.
- **Destinos («targets»):** una subida terminada ejecuta un **destino** (`registerUploadTarget("avatar", async (upload) => ... return id)`). El predeterminado es `document`, que crea una fila de `documents` que apunta al mismo archivo guardado (el id de tus `uploads/<hex>` también es `Document.file_name`: no se copia nada). El cliente elige otro con el metadato `target`.
- **Descargas:** `tenshi/uploads/RangeResponse.ts` responde `200`, `206`, `416` y `HEAD` para almacenamiento local y S3 (`IFileStorage.stat()` y `read(key, range)`). Las URL firmadas usan un token HMAC `<document>.<expiry>` (`tenshi/uploads/SignedDownloads.ts`); con S3, una URL prefirmada.
- **CSV:** un analizador RFC 4180 en flujo («streaming», `tenshi/imports/CsvParser.ts`), el registro de importadores y el job `tenshi:csv-import`. Las filas se guardan en lotes de `IMPORT_BATCH_SIZE`, cada lote en **una transacción**; si un lote falla se reintenta fila por fila para señalar las malas. El mismo job ejecutado dos veces no guarda nada dos veces.
- **Almacenamiento (fase 4):** `GET /uploads/storage` (permiso `upload.storage`, de la plataforma: el super admin) suma las subidas de toda la plataforma: el espacio en uso, los archivos, las subidas en curso, los diez dueños que más usan (organizaciones, o personas en una app sin ellas), los límites de `UPLOADS` y el archivo más grande de cada plan (`tenshi/uploads/StorageOverview.ts`). Pausar, reanudar y cancelar (`POST /uploads/:id/pause|resume|cancel`) reciben el id de la fila o el id que tus le dio a la subida.
- **Extracción:** el job `tenshi:text-extract` usa `unpdf` (PDF) y `mammoth` (DOCX). Ambos son opcionales: sin ellos la extracción termina con el error claro `LIBRARY_MISSING`.

**El módulo `document`** es el CRUD clásico de los archivos en el almacenamiento: `POST /document/add` (multipart), `GET /document/get_all`, `GET /document/file`, `GET /document/signed_url`, `GET /document/signed/:token` (público, el token es la credencial), etcétera. Los archivos pequeños todavía pueden usarlo directamente; `RESUMABLE_THRESHOLD_MB` le dice al cliente cuándo pasar a tus.

**Configuración** (`UPLOADS`, se recarga en caliente; mira [CONFIGURATION](../CONFIGURATION.md)):

| Clave | Valor por defecto | Significado |
|---|---|---|
| `MODULES.uploads` | `true` | Depende de `document` y `queue`. Apagado: las rutas responden 404; los datos y archivos se quedan. |
| `UPLOADS.CHUNK_SIZE_MB` | `8` | Tamaño de parte que el cliente debe usar. Con S3 debe ser al menos 5 (se revisa al arrancar y al recargar). |
| `UPLOADS.RESUMABLE_THRESHOLD_MB` | `10` | Por debajo, el cliente usa la subida normal. |
| `UPLOADS.DEFAULT_MAX_FILE_MB` | `1024` | Límite cuando el plan no tiene uno. |
| `UPLOADS.EXPIRATION_HOURS` | `24` | Tiempo antes de que expire una subida sin terminar. |
| `UPLOADS.SIGNED_URL_MINUTES` | `15` | Duración de una URL firmada. |
| `UPLOADS.SIGNING_SECRET` | `""` | Firma las URL (variable de entorno `TENSHI_UPLOADS_SIGNING_SECRET`); vacío = se deriva del secreto del JWT. |
| `UPLOADS.IMPORT_BATCH_SIZE` / `IMPORT_MAX_ERRORS` | `500` / `500` | Filas por transacción / máximo de errores que se guardan en el reporte. |
| `UPLOADS.IMPORT_PREVIEW_ROWS` | `1000` | Filas que lee la revisión de una importación antes de guardar nada (fase 4). |
| `UPLOADS.EXTRACT_MAX_MB` / `EXTRACT_MAX_CHARS` | `50` / `2000000` | Límites de la extracción de texto. |

**Rutas y permisos.** `upload.create | get_all | get_by_id | update | delete` (módulo `UPLOAD`, los clientes con alcance «own» (solo lo propio), los administradores ven todo dentro de su organización). Las rutas están listadas en el comentario de `tenshi/builtin/uploads/routers/UploadRoutes.ts`. Las rutas de tus son rutas de protocolo marcadas con `noProbe()` y descritas con `describe()` para que aparezcan en OpenAPI ([OpenAPI y el generador](openapi-and-generator.md)).

**El logo de una empresa (2.1l.1).** `POST /organization/branding/logo` recibe el `upload_id` de una subida terminada de la persona en la empresa activa, lee el tipo real de sus bytes (PNG, JPEG o WebP; no SVG), comprueba 512 KB y de 64 a 2048 píxeles por lado, y la **copia** a `organization-logos/<al-azar>.<ext>` en el mismo almacenamiento. Después la subida se puede borrar. Mira [Multi-tenant 3.6](multi-tenant.md#36-marca-y-marca-blanca-21l1).

### El SDK de S3 y los checksums

El almacenamiento S3 usa el AWS SDK para JavaScript v3. Desde la versión 3.729 el SDK agrega un checksum CRC a cada petición por defecto, y muchos servicios compatibles con S3 (MinIO, Ceph, R2 y otros) no lo aceptan. Cuando `FILE_STORAGE.AWS.ENDPOINT` tiene valor, Tenshi crea el cliente con `requestChecksumCalculation` y `responseChecksumValidation` en `WHEN_REQUIRED`; en AWS mismo se quedan los valores por defecto del SDK.

## 4. Por qué se hizo así

**Decisión: tus dentro de Tenshi, con los paquetes oficiales.** El protocolo es un estándar con clientes listos (`tus-js-client`, Uppy) y servidores bien probados. *Descartado:* inventar nuestro propio protocolo de partes (cada cliente necesitaría código a medida) y ejecutar un servidor tus aparte (otro proceso que desplegar y proteger). *Costo aceptado:* los paquetes son ESM y necesitan Node 22.13+ (el mínimo de Tenshi), y son **dependencias opcionales** ([ADR 0020](../adr/0020-optional-dependencies.md)): sin ellos las rutas responden 503 con lo que hay que instalar.

**Decisión: Tenshi verifica el checksum por sí mismo.** Los almacenes actuales de tus eliminaron esa extensión, pero las partes corruptas son un riesgo real en redes móviles, así que Tenshi lo hace antes de guardar. *Costo:* la parte se mantiene en memoria (de ahí el límite de `2 x CHUNK_SIZE_MB`).

**Decisión: la persona solo continúa lo que ella inició.** Ni siquiera un administrador puede hacer `PATCH` a la subida de otra persona; el rol de administrador solo puede *ver* todas las subidas (dentro de su organización). El alcance del permiso no decide esto, porque el rol de cliente tiene el permiso con alcance «all».

**Decisión: los destinos, los importadores y los extractores son registros que llena la app.** Sin lógica de negocio dentro del framework.

**Decisión: el id de tus también es la llave de almacenamiento.** Un solo nombre para la subida, el archivo y el documento: sin copias al final.

**Decisión: sin generador para este módulo.** No hay un CRUD, solo rutas de protocolo y de acciones, así que el [generador](openapi-and-generator.md) (mira también el [ADR 0019](../adr/0019-generator-first.md)) no tenía nada que generar.

## 5. Qué protege

- **Ancho de banda desperdiciado y trabajo perdido:** se reanuda desde el offset exacto; un offset incorrecto es un 409 y no cambia nada.
- **Datos corruptos:** checksum por parte (460) y checksum del archivo completo (el archivo malo se borra).
- **Abuso de disco y de costos:** el límite del plan al crear y en cada parte; las subidas abandonadas expiran y se limpian.
- **Archivos de otras personas:** toda petición sobre una subida revisa al dueño (y la organización), y responde 404 para no revelar que existe; los permisos del documento se aplican cuando se **pide** una URL firmada.
- **Filtración de enlaces:** las URL firmadas duran poco y delatan cualquier alteración (HMAC); un token alterado o vencido da 403.
- **Importaciones escritas a medias:** una transacción por lote, una fila mala nunca detiene al resto, y un job que se vuelve a ejecutar no guarda nada dos veces.
- **Importaciones y tareas de otras empresas (fase 4):** la revisión, la importación, sus filas con errores y su tarea responden solo a la persona que la inició, en la misma organización; cualquier otra recibe 404, y el admin de una empresa nunca lista los trabajos de la plataforma (403).
- **Explosiones de memoria:** el CSV se lee en flujo; la extracción lee el archivo en memoria pero solo hasta `EXTRACT_MAX_MB`; el texto se corta en `EXTRACT_MAX_CHARS` (`truncated: true`).
- **CORS:** `Range` y los encabezados de tus están permitidos y expuestos, solo para los orígenes permitidos.

Límites conocidos: el bloqueo («lock») de tus es por proceso (`MemoryLocker`), así que en un clúster de PM2 dos `PATCH` simultáneos de la misma subida en procesos distintos no se bloquearían entre sí (un cliente normalmente envía uno a la vez); y un archivo sin checksum anunciado es leído completo por el job (con S3 eso es una descarga).

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/e2e/Uploads.e2e.test.ts` | `sends a file in parts, resumes from the right offset after a cut and makes a document` (también Range 206/416); `gives a signed address that works without a token until it expires, and refuses an altered or expired one`; `verifies the checksum of each part (tus extension) and refuses a wrong one`; `refuses an upload larger than the limit of the plan, at the creation and on every part`; `cleans up the abandoned uploads ... and never touches a finished one`; `imports a CSV as a job with progress, a report of the bad rows ...`; `extracts the text of a PDF and of a DOCX as a job`. |
| `test/e2e/UploadsS3.e2e.test.ts` | `refuses parts under 5 MB with S3 and says so`; `sends a big file as a multipart upload, resumes it after a cut and serves it with Range` (usa el servidor S3 falso de `test/support/FakeS3Server.ts`). |
| `test/e2e/UploadsMulti.e2e.test.ts` | `the organization A neither sees nor continues nor changes the uploads of the organization B`. |
| `test/e2e/FilesImportsTasksMulti.e2e.test.ts` | `an import in four steps: the columns, the preview, the import with the matched columns, the counts`; `the rows with errors download as a CSV: the row as it was, with what is wrong`; `REQUIRED: the company B never sees or touches the uploads, imports or tasks of the company A`; `pause, resume and cancel work with the id tus gave the upload`. |
| `test/unit/ImportsAndTasks.test.ts` | `describe('the columns a person matches')`; `describe('the preview of an import')`; `describe('the file of the rows with errors')` (una celda nunca se ejecuta como fórmula). |
| `test/unit/UploadsHelpers.test.ts` | `describe('decideRange')`; `describe('signed downloads')`; `describe('CsvParser')` (comillas, CRLF, pedazos de cualquier tamaño); `describe('CSV importers')`; `describe('the tus packages are optional')`. |
| `test/unit/TextExtraction.test.ts` | `reads the text and the pages of a PDF`; `says a damaged PDF or DOCX cannot be read`. |

## 7. Para entrevistas

**P:** ¿Cómo funciona una subida reanudable?
**R:** Con tus, el cliente crea una subida y envía partes con `PATCH` y un `Upload-Offset`. Después de un fallo envía `HEAD` para saber el offset del servidor y continúa desde ahí. El servidor rechaza con 409 una parte que empieza en un offset incorrecto, así que las partes nunca se escriben dos veces ni fuera de orden.

**P:** ¿Qué es una petición HTTP Range y por qué la necesitan las descargas?
**R:** `Range: bytes=a-b` pide una parte de un archivo; el servidor responde `206 Partial Content` con `Content-Range`. Los reproductores de video y los gestores de descargas la usan para saltar a un punto y reanudar. Si el rango empieza después del final, la respuesta es `416`.

**P:** ¿Por qué URL firmadas?
**R:** Una etiqueta `<img>` o un enlace en un correo no pueden enviar un encabezado `Authorization`. Una URL firmada lleva un token HMAC de vida corta para un documento, así el acceso se concede en el momento en que se pide la URL (con las revisiones normales de permisos) y expira solo.

**P:** ¿Cómo importas un CSV grande sin bloquear la petición ni guardarlo a medias?
**R:** La petición solo crea una fila de importación y un job de la cola. El job lee el archivo en flujo, valida cada fila y guarda las filas en lotes, una transacción por lote. Las filas malas se reportan con su número de línea y no detienen al resto; volver a ejecutar el job no guarda las filas dos veces.

**P:** ¿Cómo mantienes opcional una librería de terceros?
**R:** Se lista en `optionalDependencies` y se carga con `require` solo cuando la función se ejecuta. Si falta, la función responde con un mensaje claro (`LIBRARY_MISSING`, o un 503 para tus) y el resto del framework funciona.

## 8. Pruébalo tú

Ejecuta la prueba de extremo a extremo de las subidas (necesita la base de datos de pruebas, mira [TESTING](../TESTING.md)):

```bash
npx jest test/e2e/Uploads.e2e.test.ts --runInBand
```

Busca `sends a file in parts, resumes from the right offset after a cut and makes a document`. Observa la secuencia: `PATCH` con 40 bytes, `HEAD` respondiendo `Upload-Offset: 40`, un `PATCH` con un offset incorrecto respondiendo `409`, y el `PATCH` final que deja la subida `complete` y crea el documento. Para revisar la lógica de Range sin base de datos ejecuta `npx jest test/unit/UploadsHelpers.test.ts -t decideRange`.

---
**Anterior:** [Webhooks](webhooks.md) · **Siguiente:** [OpenAPI, Postman y el cliente TypeScript](openapi-and-generator.md) · **Índice:** [Índice de la documentación](../README.md)
