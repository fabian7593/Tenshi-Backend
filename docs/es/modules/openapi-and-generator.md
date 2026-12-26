# OpenAPI, Postman y el cliente TypeScript

> **Módulos cubiertos:** `openapi`
> **Nivel:** avanzado  ·  **Tiempo de lectura:** 17 min
> English: [original](../../en/modules/openapi-and-generator.md)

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

Una API necesita un **contrato**: un documento que dice qué rutas existen, quién puede llamarlas y qué envían y devuelven. Tenshi no te obliga a escribirlo. **Lee tus rutas** y genera el contrato: un documento OpenAPI 3.1 (`/openapi.json`), una página Swagger para probarlo (`/docs`), una colección de Postman y un cliente TypeScript con tipos para tu front end.

La misma idea se usa para **crear código**: `npm run tenshi generate ...` escribe un módulo completo (entidad, migración, servicio, rutas, pruebas) a partir de una descripción corta, y después actualiza el contrato.

## 2. Un ejemplo pequeño y completo

**1. El contrato, en vivo.** En desarrollo el documento está abierto (no hace falta token):

```bash
curl http://localhost:3000/openapi.json
```

El comienzo de la respuesta real (la aplicación tiene 22 tags, uno por módulo, y 174 rutas con los módulos por defecto activos):

```json
{
  "openapi": "3.1.0",
  "info": { "title": "Tenshi API", "version": "1.0.0", "description": "The API of Tenshi, generated from its routes (npm run openapi)" },
  "servers": [ { "url": "http://localhost:3000" } ],
  "tags": [
    { "name": "health", "description": "GET /health and GET /ready for load balancers and Docker" },
    { "name": "auth", "description": "Register, login, tokens, sessions, password recovery and 2FA" },
    { "name": "users", "description": "The accounts of the users and their profiles" }
  ]
}
```

Abre `http://localhost:3000/docs` en un navegador: es Swagger UI, que ya apunta a `/openapi.json`. Aquí hay una operación tal como la escribió el generador, tomada del archivo `openapi.json` del repositorio (el ajuste de créditos por un admin, mira [Créditos de IA](credits.md)):

```json
"/credits/wallets/{ownerType}/{ownerId}/adjust": {
  "post": {
    "operationId": "postCreditsWalletsByOwnerTypeByOwnerIdAdjust",
    "summary": "Add or remove credits by hand (a new row of the ledger, audited)",
    "tags": ["credits"],
    "parameters": [
      { "name": "ownerType", "in": "path", "required": true, "schema": { "type": "string" } },
      { "name": "ownerId", "in": "path", "required": true, "schema": { "type": "string" } },
      { "name": "Idempotency-Key", "in": "header", "required": true, "schema": { "type": "string" },
        "description": "Required: a new value per operation (a UUID). The same key again answers the first result; the same key with another body answers 422.",
        "example": "{{idempotency_key}}" }
    ],
    "requestBody": { "required": true, "content": { "application/json": {
      "schema": { "type": "object", "required": ["amount", "reason"],
                  "properties": { "amount": { "type": "integer" }, "reason": { "type": "string" } } },
      "example": { "amount": 100, "reason": "goodwill" } } } },
    "security": [ { "bearerAuth": [], "apiKeyAuth": [] } ],
    "responses": { "200": { "description": "Success", "...": "the Tenshi envelope" },
                   "400": { "$ref": "#/components/responses/Error400" }, "403": { "$ref": "#/components/responses/Error403" } },
    "x-permission": "credits.adjust"
  }
}
```

| Campo | De dónde salió |
|---|---|
| `operationId` | Se construye con el método y la ruta: es único y se convierte en el nombre del método en el cliente. |
| `tags` | El **módulo** dueño de la ruta (con la descripción del módulo). |
| `parameters` (path, query) | La ruta; el query con los nombres que lee la ruta; los encabezados vienen de `describe()`. |
| `requestBody` | El DTO que la ruta valida, o `describe({ body })`. |
| `security` | Las listas públicas de la configuración (`REQUEST_WITHOUT_JWT`, `REQUEST_WITHOUT_API_KEY`) y `SERVER.VALIDATE_API_KEY`. |
| `x-permission` | El permiso exacto que la ruta exige (`credits.adjust`). |
| `x-relation` | En un campo de una fila o de un cuerpo: la tabla a la que apunta (`BarberService`), tomada del `@ManyToOne` de la entidad. El generador de la web lo convierte en una lista para elegir por nombre. |
| `x-list` | En un campo de una fila o de un cuerpo: la lista del UDC de la que salen sus opciones (`PET_KIND`). Una web las pide con `GET /udc/options?type=PET_KIND`. Una lista fija es un `enum`. |
| `x-rows` | En el esquema de una fila: de quién son las filas, `organization` (cada empresa tiene las suyas), `person` (cada persona tiene las suyas) u `organization_person` (las dos). Está cuando el módulo lo declara (`tenantEntities`, `personalEntities`), como hace el generador. El generador de la web decide con esto dónde va una pantalla. |
| `x-multiline` | En un texto sin límite corto (una columna `text`): el formulario muestra un cuadro de varias líneas. |
| `x-role-module` | Cuando la ruta solo dice "módulo de rol X" (una acción personalizada), se muestra el módulo en vez de adivinar una acción. |
| `responses` | El sobre de Tenshi para el 200 y los errores compartidos de `statusResponse.json` (400, 401, 402, 403, 404, 429, 500). |

En **producción** el endpoint está cerrado: `OPENAPI.PRODUCTION = "off"` (por defecto) responde 404 con este cuerpo, aunque tengas un token:

```json
{
  "status": { "id": 8, "message": "Not Found", "http_code": 404 },
  "data": null,
  "info": "The API document is not served here (OPENAPI.PRODUCTION: \"protected\" serves it with a permission)"
}
```

Con `"protected"` necesita un JWT, la API key y el permiso `openapi.read` (el admin lo tiene), y sirve el **archivo** hecho por `npm run openapi`. Swagger UI es solo para desarrollo.

**2. Los otros archivos generados.** Un comando regenera los cuatro:

```bash
npm run contract
```

| Archivo | Lo hace | Para qué |
|---|---|---|
| `openapi.json` | `npm run openapi` | Cualquier herramienta que lea OpenAPI. Siempre la aplicación **completa** (todos los módulos activos). |
| `Tenshi.postman_collection.json` + `Tenshi.postman_environment.json` | `npm run postman` | Postman: una carpeta por módulo y una petición por operación, con `Authorization: Bearer {{auth_jwt}}` y `x-api-key: {{secret_api_key}}`. El entorno solo tiene `host` y las llaves, vacías. |
| `client/tenshi-client.ts` | `npm run client` | Un cliente con tipos, en un solo archivo, sin dependencias. |

Una petición de la colección de Postman se ve así (generada, nunca editada a mano):

```json
{
  "name": "POST /ai_credit_rate/add",
  "request": {
    "method": "POST",
    "header": [
      { "key": "Authorization", "value": "Bearer {{auth_jwt}}", "type": "text" },
      { "key": "x-api-key", "value": "{{secret_api_key}}", "type": "text" }
    ],
    "url": { "raw": "{{host}}/ai_credit_rate/add", "host": ["{{host}}"], "path": ["ai_credit_rate", "add"] },
    "body": { "mode": "raw", "raw": "{}", "options": { "raw": { "language": "json" } } }
  }
}
```

Las cosas especiales que Postman necesita (un script que guarda el token después del login, una carpeta que ejecuta 10 peticiones a la vez) van en `automation/postman-scenarios.json`, que se mezcla en cada generación.

Usar el cliente TypeScript en tu front end:

```ts
import { TenshiClient } from "./client/tenshi-client";

const api = new TenshiClient({
    baseUrl: "https://api.example.com",
    apiKey: "<your-api-key>",
    getToken: () => localStorage.getItem("access_token"),
});

// un método por operación; su tipo indica los params, los headers y el body
await api.postCreditsWalletsByOwnerTypeByOwnerIdAdjust({
    params: { ownerType: "user", ownerId: "<user-id>" },
    headers: { "Idempotency-Key": crypto.randomUUID() },
    body: { amount: 100, reason: "goodwill" },
});
```

Una respuesta que no sea 2xx lanza `TenshiApiError` con `httpStatus` y `body`.

**3. El generador.** Para crear un módulo nuevo, descríbelo y deja que Tenshi lo escriba. Primero pregunta qué haría (`--dry-run` no escribe nada):

```bash
npm run tenshi -- generate module Invoice --tenant '--fields=number:string!,total:number,note:text?' --dry-run
```

```
would create src/entity/Invoice.ts
would create src/migrations/invoice/1795997883813-Invoice.ts
would create src/modules/invoice/dtos/InvoiceDTO.ts
would create src/modules/invoice/validations/InvoiceValidations.ts
would create src/modules/invoice/repositories/InvoiceRepository.ts
would create src/modules/invoice/services/InvoiceService.ts
would create src/modules/invoice/controllers/InvoiceController.ts
would create src/modules/invoice/routers/InvoiceRoutes.ts
would create src/modules/invoice/InvoiceModule.ts
would create test/unit/Invoice.test.ts
would create test/integration/Invoice.test.ts
would create test/e2e/Invoice.e2e.test.ts
would add Invoice to APP_MODULES in src/appModules.ts
would create src/modules/invoice/module.spec.json

Dry run: nothing was written.
```

Sintaxis de los campos: `name:type`, con uno de estos diez tipos: `string`, `text`, `int`, `number`, `boolean`, `date`, `datetime`, `options`, `list`, `json` ([qué guarda cada uno, y cuál es para dinero](../core/modules-and-generator.md#los-tipos-de-un-campo)); `?` = opcional, `!` = único dentro de cada empresa o persona ([cómo](../core/modules-and-generator.md#valores-que-no-se-repiten)) (`number:string!` es un string único y obligatorio; un boolean siempre es verdadero o falso, así que `paid:boolean?` se rechaza con un mensaje claro). Sin `--dry-run` escribe esos archivos, **registra el módulo** en `src/appModules.ts`, ejecuta `npm run contract` y ejecuta las pruebas que escribió.

Para varias tablas, relaciones y endpoints extra, escribe una **spec** (JSON, validada; el ejemplo es `automation/specs/examples/task-list.json`):

```json
{
    "module": "tasks",
    "description": "A list of tasks: lists that hold tasks",
    "tenant": false,
    "tables": [
        { "name": "TaskList", "fields": [ { "name": "title", "type": "string", "required": true, "unique": true }, "notes:text?" ] },
        { "name": "Task", "fields": [ { "name": "title", "type": "string", "required": true, "index": true },
                                      { "name": "done", "type": "boolean" }, { "name": "due_date", "type": "date", "required": false } ] }
    ],
    "relations": [ { "type": "one-to-many", "parent": "TaskList", "child": "Task", "field": "list_id", "required": true, "onDelete": "CASCADE" } ],
    "endpoints": [ { "table": "Task", "name": "complete", "method": "POST", "path": "complete", "description": "Mark a task as done",
                     "body": { "id": "int", "note": "string?" }, "response": { "id": "int", "done": "boolean" }, "audited": true } ]
}
```

Un grupo de valores fijos se escribe en la spec como `{ "name": "status", "type": "options", "options": ["pending", "ready"] }`, o corto, `"status:options=pending/ready"`.

```bash
npm run tenshi -- generate -- --spec automation/specs/examples/task-list.json --dry-run
```

Esto planea 24 acciones: para cada una de las dos tablas una entidad, DTO, validaciones, repositorio, servicio, controlador, rutas y tres archivos de pruebas; una migración para todo el módulo; el archivo de `defineModule`; el registro; y `module.spec.json`. El endpoint extra `complete` se escribe con un **TODO** en el servicio que lanza "not written yet" (responde 500 con una referencia en el registro) hasta que escribas la regla de negocio.

Otros comandos: `generate entity <module> <Name>` (agrega una tabla a un módulo que ya existe, con `--belongs-to=<Table>` o `--many-to-many=<Table>`) y `generate endpoint <module> <Table> <name>` (agrega una ruta con un TODO). `npm run tenshi -- --help` lista todo.

> **En PowerShell de Windows**, escribe el doble guion entre comillas: `npm run tenshi '--' generate ...`.

## 3. Cómo funciona por dentro

**La sonda (probe).** Toda ruta de Tenshi empieza igual: construye un `RequestHandler` con `RequestHandlerBuilder` (permiso, campos obligatorios, DTO, créditos, transacción) y solo después llama al controlador. Para documentar una ruta, el generador **ejecuta el handler de Express de esa ruta con una petición inventada** mientras una "sonda" está activa. `RequestHandlerBuilder.build()` ve la sonda y lanza `ProbeStop` con el handler que acaba de construir. Nada después de `build()` se ejecuta: ni controlador, ni servicio, ni base de datos.

```mermaid
flowchart LR
    R[rutas de cada módulo] --> P[RouteProbe: corre cada handler con una petición inventada]
    P -->|ProbeStop con el RequestHandler ya armado| C[RouteCollector]
    C -->|permiso, campos del body, campos de la respuesta| B[OpenApiBuilder]
    E[EntitySchema: columnas de TypeORM] --> B
    D[notas de describe] --> B
    B --> O[openapi.json]
    O --> M[postman_collection.json]
    O --> T[client/tenshi-client.ts]
```

- `RouteRegistry.ts` recuerda cada router con su módulo (el módulo se vuelve el **tag**) y las notas de `describe()`.
- `RouteCollector.ts` extrae el permiso (exacto: `requirePermission(...)`, o un método de controlador genérico como `getAll` que significa `<module>.get_all`), la forma del cuerpo (llama a `entityFromPostBody()` con un cuerpo que registra qué llaves se leen) y la respuesta (`entityToResponse(new Entity())`).
- `EntitySchema.ts` convierte los decoradores de columnas de TypeORM en JSON Schema (obligatorio, nulable, largo, herencia), sin tocar la base de datos.
- `OpenApiBuilder.ts` arma el documento.

**Lo que debes hacer como autor de una ruta** (dos reglas):

1. **Construye primero el `RequestHandlerBuilder`**, antes de cualquier trabajo en el handler. Una ruta que hace trabajo antes de `build()` lo ejecutaría con una petición falsa.
2. **Marca las rutas de protocolo con `noProbe(handler)`** (las rutas de subida tus, `/openapi.json`, `/docs`, descargas firmadas) y documéntalas con `describe()`:

```ts
this.describe("post", "/me/credits/packs/:id/purchase", {
    summary: "Buy a pack of AI credits",
    headers: IDEMPOTENCY_KEY_HEADERS,
    body: { type: "object", properties: { provider: { type: "string" }, payment_method_token: { type: "string" } } },
    example: { provider: "{{payment_provider}}", payment_method_token: "{{payment_method_token}}" },
});
```

`describe(method, path, { summary, description, path, body, noBody, query, paged, response, errors, example, contentType, headers })` completa lo que el builder no puede saber. Tres de ellas mantienen correcto un cliente hecho desde el contrato:

- `paged: true` en una ruta que responde una página de una lista con su propia consulta: el documento trae entonces `page` y `size` con sus límites, y `pagination` en la respuesta. Nunca escribas `page` y `size` a mano en `query`.
- `path: { id: { type: "integer" } }` da el schema de un parámetro de la ruta. Un nombre de la ruta se documenta solo ahí: si también está en `query`, se deja fuera de la consulta.
- `errors: [402]` suma las respuestas que solo conoce el código de la ruta (aquí, que no queda un asiento en el plan). Una ruta con `.spendQuota(metric)` no necesita nada: su 402 y el nombre del límite (`x-plan-limit`) se escriben solos.

**La sonda nunca corre en producción.** Con `SERVER.IS_DEBUGGING` apagado, `GET /openapi.json` sirve el **archivo** hecho por `npm run openapi` (`OPENAPI.FILE`), filtrado a los módulos que están montados y activos. Sin el archivo la respuesta es 404 con `OPENAPI_FILE_MISSING`, que dice cómo hacerlo. El Dockerfile copia `openapi.json` dentro de la imagen. Como defensa en profundidad, mientras corre una sonda `assertNotProbing()` hace que las puertas hacia el exterior fallen con `ProbeBlockedError`: abrir la base de datos, transacciones, llamadas a proveedores de pago, peticiones de OAuth, llamadas HTTP de IA, enviar correo y entregar «webhooks».

**Mantener los archivos sincronizados.** `npm run contract -- --check` no escribe nada y falla si un archivo generado está viejo. La misma revisión es una prueba (`test/e2e/OpenApi.e2e.test.ts`): si agregas una ruta y olvidas ejecutar `npm run contract`, una prueba falla. Eso es a propósito.

**¿Por qué 174 rutas en vivo y más en el archivo?** El documento en vivo describe lo que está **montado y activo** (un módulo apagado no aparece, y las rutas que necesitan otro módulo se ocultan); `npm run openapi` escribe la aplicación **completa** con todos los módulos activos.

**Configuración** (`OPENAPI`, se recarga en caliente; mira [CONFIGURATION](../CONFIGURATION.md)):

| Llave | Por defecto | Significado |
|---|---|---|
| `MODULES.openapi` | `true` | Apagado: `/openapi.json` y `/docs` responden 404. |
| `OPENAPI.PRODUCTION` | `"off"` | `"off"` (404) o `"protected"` (JWT + API key + `openapi.read`). Desarrollo siempre está abierto. |
| `OPENAPI.FILE` | `"openapi.json"` | El archivo que se sirve en producción. |
| `OPENAPI.TITLE` / `VERSION` / `DESCRIPTION` | nombre de la empresa / `"1.0.0"` / texto | El bloque `info`. |

`swagger-ui-dist` es una **dependencia opcional** ([ADR 0020](../adr/0020-optional-dependencies.md)): sin ella `/docs` responde 404 con el motivo y `/openapi.json` sigue funcionando. Solo se sirven tres archivos suyos más nuestro propio `swagger-initializer.js`, desde el mismo servidor, así que el Content-Security-Policy de helmet no necesita aflojarse.

**Internos del generador.** `automation/Tenshi.ts` es el único punto de entrada; `automation/GenerateCommand.ts` y `automation/ModuleGenerator.ts` planean los archivos (funciones puras: planear dos veces da los mismos archivos), y al escribir **nunca se sobrescribe**: un archivo que ya existe se informa como `kept`. El código generado lleva anclas (`// tenshi:endpoints`, `// tenshi:actions`...) que `generate entity` y `generate endpoint` usan para editarlo más tarde. `module.spec.json` recuerda las tablas de un módulo generado. El generador vive en `automation/` (una herramienta de desarrollo que se ejecuta con ts-node), no en `tenshi/`.

**Ejemplos (2.1).** Cada operación del documento trae un ejemplo de su body y de su respuesta `200` (y cada componente de error uno de su envoltorio), así una web puede correr un backend falso y pruebas de contrato solo con el documento. Una ruta dice lo que envía con `describe({ example, responseExample })`; si no lo dice, el ejemplo sale de los schemas (textos como `<field>`, números `0`, el primer valor de un enum). Una prueba falla si una operación no tiene ejemplo.

**La convención de las listas (2.1).** Todo `get_all` del núcleo acepta `sort` (una columna de una lista que declara la entidad, nunca una columna libre), `order` (`asc` o `desc`), `q` (un texto buscado en las columnas que declara la entidad) y sus filtros simples (`?status=active`, `?created_date_from=2026-01-01&created_date_to=2026-01-31`), junto a `page` y `size`; la respuesta conserva su forma de 2.0 y su `pagination.total`. Lo que la lista no permite (un `sort` que no es una de sus columnas, un `order` malo, un valor de filtro que no encaja) se **ignora**, como en 2.0, y se nombra en una cabecera `Warning: 299 - "unknown sort ignored"` (y en el log de depuración); nunca se usa en la consulta. Una lista se declara con `defineListSpec({ sort, search, filters })` y `RequestHandlerBuilder.setListQuery(spec)` (una ruta con consulta propia usa `describe({ list })` y `listQueryOf`); cada valor llega a la base de datos como parámetro y cada columna sale del spec. Un filtro solo **reduce** lo que la ruta ya permite: sobre una columna que la ruta limita (`user_id` para un rol que solo tiene sus propias filas) se cumplen las dos condiciones, así que `?user_id=<otra persona>` no encuentra nada. El documento muestra los parámetros de cada lista (con los valores permitidos de `sort` como `enum`) solo en sus rutas GET: un router que da el mismo spec a todos sus handlers (las invitaciones, los miembros) nunca documenta filtros en sus rutas POST, PUT o DELETE, y `npm run tenshi generate` escribe un `<ENTIDAD>_LIST` para cada entidad nueva. Los specs del núcleo están en `tenshi/generics/CoreListSpecs.ts`.

**Columnas de otra tabla en una lista (2.1).** Una lista que ejecuta su propia consulta (`applyListQuery` con un query builder de TypeORM, o `listSql`) puede buscar, filtrar y ordenar por columnas de otra tabla. El spec declara la tabla una vez, `joins: { person: { table: "users", from: "user_id", to: "id", skipDeleted: true } }` (`to` es `id` por defecto; `skipDeleted` hace que una fila borrada cuente como ninguna fila, así que sus columnas son `null`), y luego nombra las columnas como `"person.first_name"` en `search`, `filters` y `sort`. `sortBy: { name: ["person.first_name", "person.last_name"] }` deja que un nombre de `sort` (`?sort=name`) represente varias columnas, en la dirección de `order`. `defineListSpec` revisa cada nombre, y una columna de un alias que no está declarado lanza un error. `applyListQuery` agrega el LEFT JOIN una sola vez, solo cuando la consulta lo usa (una lista que además muestra las columnas unidas llama antes a `ensureListJoin`). El join debe llegar a una fila por cada fila de la lista (una llave como `users.id`). Las listas que pasan por el repositorio genérico (`find`) no lo usan. Las personas de una organización son el ejemplo: `MEMBER_LIST` y `OrganizationMemberRepository.listWithPeople`.


### 3.1 Respuestas con tipo: `namedSchema`

`describe(method, path, { query, queryRequired })` documenta los parámetros de consulta de una ruta: `query` da el esquema de cada uno y `queryRequired` lista los nombres obligatorios (los demás son opcionales); `openapi.json` los marca `required: true`. Ejemplo: `GET /auth/oauth/:provider/start` exige `client_state`.

`describe(method, path, { response, responseExample })` dice qué es `data`. Para una respuesta que comparten varias rutas, regístrala una vez: `const MEMBER = namedSchema("OrganizationMember", { type: "object", required: [...], properties: {...} })` (`tenshi/openapi/NamedSchemas.ts`) y usa el `$ref` que devuelve donde va el schema. El documento deja en `components.schemas` solo los schemas a los que apunta alguna ruta (así un módulo apagado no deja nada), y registrar un nombre dos veces con otra definición detiene el arranque. Un cliente generado recibe tipos reales en vez de `unknown`. Los schemas de las organizaciones están en `tenshi/builtin/organization/OrganizationSchemas.ts` y los de la facturación en `tenshi/builtin/billing/BillingSchemas.ts`; `test/e2e/ContractResponsesOrganizations.e2e.test.ts` y `test/e2e/ContractResponsesBilling.e2e.test.ts` comparan respuestas reales con ellos (`test/support/schemaCheck.ts`). El dinero es un entero en unidades menores con un texto `..._display`; una fecha es un texto ISO 8601 o `null`.

### 3.2 El body de cada ruta

Una ruta que lee un body dice qué es, en su router: `describe("post", path, { body, example })` con los campos, su `type`, la lista `required`, `enum`, `minimum` / `maxLength` y el resto de los límites, y un `example`. Un texto opcional que puede venir vacío es `type: ["string", "null"]` (OpenAPI 3.1; `nullable` no existe ahí). Un POST, PUT o PATCH que **no** lee body (un `cancel`, un `archive`, la acción de un id en la ruta) dice `noBody: true` y la operación no tiene `requestBody`: sin eso el builder documentaría «cualquier objeto» y un cliente generado dejaría enviar cualquier cosa.

`test/e2e/ContractRequestBodies.e2e.test.ts` recorre el documento y falla cuando una ruta deja su body como «cualquier objeto» (sin propiedades ni referencia), cuando una propiedad de un body no dice su tipo, cuando aparece `nullable` o cuando un body no tiene ejemplo. Los únicos bodies que quedan libres están en `GENERIC_ALLOWED` de esa prueba, cada uno con su motivo: las preferencias (`PUT /me/preferences`: las claves son las definiciones del proyecto) y el webhook de un proveedor de pagos (la forma es la del proveedor). Los bodies de las rutas de facturación, créditos y organizaciones viven junto a sus respuestas en `BillingSchemas.ts`, `CreditSchemas.ts` y `OrganizationSchemas.ts`.

## 4. Por qué se hizo así

**Decisión: el contrato se genera desde el código** (la sonda) en vez de usar anotaciones o un archivo escrito a mano. Mira el [ADR 0017](../adr/0017-contract-generated-from-code.md).

- *Descartado:* escribir decoradores `@ApiProperty` o un YAML junto a cada ruta (dos lugares que se desalinean), o reescribir cada ruta en un DSL declarativo.
- *Costo aceptado:* la sonda ejecuta código real de la ruta hasta `build()`, así que los autores deben seguir la regla 1; un tiempo límite de 1 segundo, `noProbe()` y una prueba que encuentra las rutas que no se pudieron sondear reducen el riesgo. Las rutas que leen el cuerpo dentro del controlador no tienen esquema a menos que agregues `describe()`.

**Decisión: la sonda está apagada en producción.** Ejecutar código de rutas para describir la API está bien en desarrollo, pero un servidor de producción sirve un archivo producido al compilar. Una petición falsa nunca debe llegar a una base de datos ni a un proveedor.

**Decisión: Postman y el cliente salen del OpenAPI**, no de las rutas otra vez. Una sola fuente, tres salidas; una prueba revisa que cada operación esté en Postman y que cada petición de Postman caiga en una operación. *Descartado:* una colección editada a mano (siempre estaba desactualizada). El cliente TypeScript pesa ~60 KB y lo genera un script propio pequeño: ninguna dependencia nueva.

**Decisión: el generador primero.** Un módulo nuevo lo produce `npm run tenshi generate`, y después se adapta. Así todo módulo tiene la misma forma (permisos con `grantTo`, acciones auditadas, una migración idempotente, tres tipos de pruebas), y las revisiones de código miran las reglas de negocio, no el código repetitivo. Mira el [ADR 0019](../adr/0019-generator-first.md) y [Módulos y el generador](../core/modules-and-generator.md).

**Decisión: publicar un permiso solo cuando es exacto.** Para las acciones personalizadas el documento muestra el módulo de rol y ninguna acción adivinada: un permiso equivocado en la documentación es peor que ninguno.

## 5. Qué protege

- **Documentación que miente:** sale de las mismas declaraciones que el servidor hace cumplir (permiso, DTO, campos obligatorios), y una prueba falla cuando los archivos están viejos.
- **Filtrar la superficie de la API:** cerrado por defecto en producción; el modo protegido necesita tres credenciales.
- **Efectos secundarios al documentar:** la sonda se detiene en `build()`, tiene un tiempo límite, y las puertas hacia la base de datos, proveedores, OAuth, IA, correo y webhooks están cerradas mientras corre (`ProbeBlockedError`).
- **Debilitar la seguridad de la página:** los archivos de Swagger UI se sirven del mismo origen, así que el CSP no necesita `unsafe-inline` ni otros hosts; `/docs/package.json` y los trucos con rutas responden 404.
- **Secretos en archivos generados:** el entorno de Postman solo tiene llaves vacías y `host`; `init` y el generador nunca aceptan secretos como argumentos.
- **Sobrescribir tu trabajo:** el generador nunca sobrescribe un archivo; las ediciones a archivos existentes ocurren solo en anclas declaradas, y revisa que existan **antes** de escribir nada.
- **Specs malas:** la spec se valida y cada error se informa junto con la llave que lo tiene (nombres que chocan, relaciones que no pueden funcionar, nombres más largos de lo que acepta MariaDB).

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/e2e/OpenApi.e2e.test.ts` | `development: the document is open ... valid OpenAPI 3.1`; `production, off (the default): the document and the Swagger UI answer 404, even with a token`; `production, protected: it needs a token, the API key and the permission openapi.read`; `has every route the app mounts, and only those`; `convention: every route builds its RequestHandlerBuilder before any work, or is marked noProbe()`; `a route that writes to the database or calls a provider before building its handler does neither while it is probed`; `production never probes: it serves the file of npm run openapi`; `describe('the generated files')`. |
| `test/unit/OpenApiProbe.test.ts` | `stops a route at build() and returns what it declared`; `never runs a handler marked with noProbe()`; `gives up on a handler that never answers`; `while a route is probed, the doors to the transactions, the providers and the email are closed`. |
| `test/unit/OpenApiBuilder.test.ts` | `is OpenAPI 3.1 and validates against the official schema`; `documents the generic CRUD from the DTO: permission, query, body, answer`; `gives every operation its own id`. |
| `test/unit/ContractGenerators.test.ts` | `describe('postmanFromOpenApi')`; `describe('the TypeScript client generator')` (`compiles with the options of the project`); `describe('TenshiClient ...with a fake fetch')` (`throws TenshiApiError with the status and the body when the answer is not 2xx`). |
| `test/unit/ModuleGenerator.test.ts` | `describe('parseFields')`; `describe('planModule')` (`plans the twelve files`); `writes the files and keeps the ones that exist`. |
| `test/unit/Spec.test.ts`, `test/unit/SpecPlan.test.ts` | `parseSpec`: `the mistakes are reported together`; `planFeature` para una spec con relaciones 1-N y N-N; `a dry run says what it would do and writes nothing`. |
| `test/e2e/ModuleGenerator.e2e.test.ts`, `test/e2e/SpecGenerator.e2e.test.ts` | Generan un módulo real en una carpeta temporal, compilan sus archivos, ejecutan su migración dos veces, revisan sus rutas en el documento OpenAPI y ejecutan las pruebas que escribió. |

## 7. Para entrevistas

**P:** ¿Cómo produce Tenshi su documento OpenAPI sin anotaciones?
**R:** Ejecuta el handler de cada ruta con una petición falsa hasta que `RequestHandlerBuilder.build()` lanza un `ProbeStop` especial con el handler que configuró la ruta. De ahí lee el permiso, los campos obligatorios y el DTO, y de la entidad de TypeORM lee los tipos de las columnas. Nada después de `build()` se ejecuta, así que no se toca ninguna base de datos ni servicio.

**P:** ¿Por qué no escribir el archivo OpenAPI a mano, o usar decoradores?
**R:** Dos fuentes de verdad se desalinean. Generar desde las declaraciones que el servidor ya hace cumplir mantiene la documentación honesta, y una prueba falla si los archivos generados están desactualizados.

**P:** ¿Es seguro exponer `/openapi.json` en producción?
**R:** Por defecto responde 404. En modo `protected` necesita un JWT, la API key y un permiso, y sirve un archivo generado al compilar, sin ejecutar nunca la sonda en producción.

**P:** ¿Qué te da el generador y qué te deja a ti?
**R:** Escribe los 12 archivos aburridos (entidad, migración idempotente, DTO, servicio, controlador, rutas, definición del módulo con permisos y acciones auditadas, y tres archivos de pruebas) y registra el módulo. Los endpoints extra vienen con un `TODO` que falla de forma ruidosa hasta que escribas la regla. Nunca sobrescribe archivos existentes.

**P:** ¿Por qué generar un cliente con tipos?
**R:** El front end obtiene un método por operación con params, headers y body tipados, así que un campo renombrado o un encabezado faltante es un error de compilación en vez de un error en tiempo de ejecución.

## 8. Pruébalo tú

1. Mira qué haría el generador, sin escribir nada:

```bash
npm run tenshi -- generate module Invoice --tenant '--fields=number:string!,total:number,note:text?' --dry-run
```

Observa las 12 líneas `would create` del módulo, la línea que lo registra en `src/appModules.ts` y el final `Dry run: nothing was written.`

2. Revisa que los archivos del contrato generados estén al día (esta prueba necesita la base de datos de pruebas, mira [TESTING](../TESTING.md)):

```bash
npx jest test/e2e/OpenApi.e2e.test.ts --runInBand -t "generated files"
```

Observa `are the ones the code makes today (run npm run contract when this fails)`. Luego inicia la app en desarrollo y abre `http://localhost:3000/docs`.

---
**Anterior:** [Subidas (tus), archivos e importaciones](uploads.md) · **Siguiente:** [Auditoría y registros](audit-and-logs.md) · **Índice:** [Índice de la documentación](../README.md)
