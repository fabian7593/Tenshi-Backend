# Capas y una petición de principio a fin

> **Módulos cubiertos:** `core`
> **Nivel:** básico  ·  **Tiempo de lectura:** 14 min
> English: [original](../../en/core/request-lifecycle.md)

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

Cada petición en Tenshi recorre el mismo camino: **rutas → controller → `RequestHandlerBuilder` → `GenericService` → `GenericRepository` → adaptador**. Cada capa hace un solo trabajo, así que puedes leer cualquier módulo de la misma manera.

La mayor parte del código CRUD no se escribe a mano. La ruta *declara* lo que necesita (rol, campos obligatorios, filtros) y las clases genéricas hacen el trabajo. Solo escribes código para lo que es especial.

## 2. Un ejemplo pequeño y completo

Usamos el módulo incluido `udc` (listas simples, como motivos o categorías). Sus permisos pertenecen al módulo de roles `UNIT_DYNAMIC_CENTRAL`. Lo llamamos con el token del super admin, así que la petición está permitida.

**Crear una fila**

```bash
curl -X POST http://localhost:3000/udc/add \
  -H "Authorization: Bearer {{token}}" \
  -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "docs-w5-mx2iahn1-u1", "name": "Reason one", "value1": "v1", "type": "CATEGORY" }'
```

Respuesta real (HTTP 200):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 1788,
    "code": "docs-w5-mx2iahn1-u1",
    "name": "Reason one",
    "type": "CATEGORY",
    "father_code": null,
    "description": null,
    "value1": "v1",
    "value2": null,
    "country_iso_code": null,
    "metadata": null,
    "created_date": "2026-11-30T00:04:45.000Z",
    "updated_date": null,
    "user_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
    "user_updated_id": null
  },
  "info": "Insert Entry Successful"
}
```

| Campo | Significado |
|---|---|
| `status.id` / `message` / `http_code` | El mismo sobre (envelope) en todas las respuestas. `id` 1 es éxito. |
| `data` | Lo que devuelve `entityToResponse` del DTO (aquí, la fila guardada). |
| `data.id` | Lo crea la base de datos. |
| `data.user_id` | **No** se lee del cuerpo: el controller lo toma del JWT (`setUserId`). |
| `data.created_date` / `updated_date` | Los llena la entidad. `updated_date` es `null` hasta la primera edición. |
| `info` | Un texto para personas que viene de `messages.json` (`Insert Entry Successful`). |

**Leerla de vuelta** (`GET /udc/get?id=1788`) da el mismo `data` y `"info": "Get Entry Successful"`. **Una lista** (`GET /udc/get_all?code=docs-w5-mx2iahn1-u1`) da `data` como un arreglo, `"info": "Get Entries Successful"` y un bloque `pagination`:

```json
"pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
```

`pagination` solo aparece en las listas. `size` es 50 por defecto.

**El sobre de error** tiene la misma forma, con `data: null`. Estas son respuestas reales del mismo módulo:

| Petición | HTTP | `status` | `info` |
|---|---|---|---|
| `POST /udc/add` sin `name` ni `value1` | 400 | `{ "id": 6, "message": "Validations Error", "http_code": 400 }` | `Missed Required Fields` |
| Una ruta pública sin `x-api-key` (una privada revisa primero la sesión) | 400 | `{ "id": 6, "message": "Validations Error", "http_code": 400 }` | `Missed Required Header` |
| Una ruta privada sin el encabezado `Authorization` (sin sesión) | 401 | `{ "id": 4, "message": "Unauthorized", "http_code": 401 }` | `You are not signed in: sign in and send the access token in the Authorization header` |
| Una ruta privada con un token que no es válido o que venció | 401 | `{ "id": 4, "message": "Unauthorized", "http_code": 401 }` | `Your session is not valid or has expired: sign in again, or renew it with the refresh token` |
| `GET /udc/get?id=999999999` | 404 | `{ "id": 8, "message": "Not Found", "http_code": 404 }` | `Entry doesn't exists` |
| `POST /udc/add` hecho por un `CUSTOMER` (sin permiso) | 403 | `{ "id": 9, "message": "Forbidden", "http_code": 403 }` | `This user is not authorized to perform this function` |

El cuerpo completo del 403:

```json
{
  "status": { "id": 9, "message": "Forbidden", "http_code": 403 },
  "data": null,
  "info": "This user is not authorized to perform this function"
}
```

Un error del servidor responde un mensaje genérico y una **referencia de error**; los detalles reales (enmascarados) van solo al log con la misma referencia. Un `code` duplicado no filtra el texto del SQL: el cliente recibe una respuesta curada (mira las pruebas).

## 3. Cómo funciona por dentro

```mermaid
flowchart TD
    C[Cliente] --> MW["Middlewares<br/>request id, CORS, mantenimiento, JSON, helmet,<br/>rate limit, JWT + API key"]
    MW --> R["Rutas<br/>UdcRoutes extends GenericRoutes"]
    R --> B["RequestHandlerBuilder<br/>declara las reglas, build()"]
    B --> CT["Controller<br/>GenericController"]
    CT --> S["GenericService<br/>rol, campos obligatorios, regex, captura errores"]
    S --> RP["GenericRepository<br/>scope, tenant, transacción"]
    RP --> A["Adaptador<br/>TypeORM / MariaDB"]
    A --> DB[(Base de datos)]
    CT -. "eventos después del commit" .-> EB[EventBus]
```

Paso a paso para `POST /udc/add`:

1. **Middlewares** (`tenshi/app/App.ts`). En orden: request id, CORS, `/health` y `/ready`, mantenimiento, cuerpo JSON, helmet, rate limit, `StartMiddleware` (JWT y API key, pone `jwtData` en `res.locals`), logging. Una ruta privada sin sus encabezados se detiene aquí con 400.
2. **Ruta** (`tenshi/builtin/udc/routers/UdcRoutes.ts`). La clase del router extiende `GenericRoutes`. El manejador **construye primero el `RequestHandler`** y después llama al controller:

   ```ts
   const requestHandler : RequestHandler =
           new RequestHandlerBuilder(res,req)
           .setAdapter(new UdcDTO(req))
           .setMethod("insertUdc")
           .setRequiredFiles(requiredBodyList)
           .isValidateRole("UNIT_DYNAMIC_CENTRAL")
           .build();

   this.getController().insert(requestHandler);
   ```

   El builder (`tenshi/generics/RequestHandler/RequestHandlerBuilder.ts`) es una cadena simple: módulo de rol, campos obligatorios, regex, filtros, borrado lógico, `transactional()`, `requirePermission()`, `requireCredits()`... Construir primero importa: el generador de OpenAPI se detiene en `build()` para leer lo que la ruta declaró.
3. **Controller** (`GenericController.insert`). Corre dentro de `runRequestTransaction` (no hace nada a menos que la ruta sea `.transactional()`), le pide al service que revise todo y solo entonces hace el trabajo.
4. **Service** (`GenericService.insertService`). Revisa, en este orden: que el rol tenga el permiso (`validateRole`, 403), la regla de dueño dinámico, los campos obligatorios (400), la regex (400). Luego ejecuta el trabajo. Cualquier excepción termina en `generalError`: un 500 seguro, nunca un rechazo sin manejar (unhandled rejection).
5. **Trabajo del controller.** Pone `user_id` desde el JWT, llama a `repository.add(body)`, publica `entity.created` a través del service (`notifyCreated`) y responde con `httpExec.successAction(...)`.
6. **Repositorio** (`GenericRepository.add`). La única capa que habla con la base de datos. Espera la conexión (`ready()`), usa la **transacción en curso** si hay una, y llena la columna del tenant en modo multi-tenant (varias organizaciones).
7. **Adaptador.** TypeORM sobre el motor de `DB.TYPE` ([Elegir la base de datos](../DATABASES.md)). El SQL crudo pasa por los adaptadores de `DBPersistanceFactory`.
8. **Evento.** `entity.created` se entrega a los suscriptores (la auditoría escribe una fila). Dentro de una transacción espera al commit.

El mismo camino para una actualización:

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente
    participant MW as Middlewares
    participant R as UdcRoutes
    participant CT as GenericController
    participant S as GenericService
    participant RP as GenericRepository
    participant DB as MariaDB
    C->>MW: PUT /udc/edit?id=7
    MW->>R: res.locals = jwtData, httpExec, validation
    R->>R: RequestHandlerBuilder.build()
    R->>CT: update(requestHandler)
    CT->>S: updateService(...)
    S->>S: permiso, regex, id en el query
    CT->>RP: updateWithChanges(7, body, scope)
    RP->>DB: SELECT dentro del scope, luego UPDATE
    DB-->>RP: fila, o nada
    RP-->>CT: antes y después, o null
    CT-->>C: 200 data, o 404 cuando es null
```

**Configuración** (mira [CONFIGURATION.md](../CONFIGURATION.md)): `SERVER.SECRET_API_KEY` y `HTTP_REQUEST.REQUEST_WITHOUT_JWT` (rutas públicas), `SERVER.RATE_LIMIT`, `UDC.TYPES` (valores válidos de `type`), `DB.TRANSACTION_RETRIES` (por defecto 2) y `DB.TRANSACTION_RETRY_DELAY_MS` (por defecto 50).

**Permisos.** `isValidateRole("UNIT_DYNAMIC_CENTRAL")` más el método del controller (`insert`, `update`, `delete`, `getById`, `getAll`) forman la clave `unit_dynamic_central.<action>` (por ejemplo `unit_dynamic_central.get_all`). El módulo los declara en `UdcModule.ts`; el admin los recibe cuando se siembran por primera vez. Detalles en [Roles y permisos](../modules/roles-and-permissions.md).

**Rutas del CRUD genérico.** `/get`, `/get_all`, `/add`, `/edit`, `/delete`, más las rutas masivas `/add_multiple`, `/edit_multiple`, `/edit_multiple_by_ids`, `/delete_multiple`.

## 4. Por qué se hizo así

- **Declarar, no programar.** Una ruta lista *qué* necesita; las mismas revisiones corren igual en todas partes. Un junior puede leer la API desde un solo archivo. El costo: debes aprender el vocabulario del builder.
- **Capas con un solo trabajo.** Solo el repositorio toca la base de datos, solo el service convierte errores en respuestas seguras. Una ruta nunca arma SQL.
- **Construir primero el handler.** El contrato OpenAPI se genera ejecutando cada ruta hasta `build()` (una «sonda», probe), así que ninguna ruta se describe a mano. Mira [OpenAPI, Postman y el cliente TypeScript](../modules/openapi-and-generator.md) y el [ADR 0017](../adr/0017-contract-generated-from-code.md). El costo es una regla: no hagas trabajo real antes de `build()`.
- **Transacciones ambientales.** El repositorio se une a la transacción en curso, así que los métodos genéricos participan sin recibir un manager. Mira el [ADR 0009](../adr/0009-ambient-transactions-and-savepoints.md) y [Transacciones y concurrencia](transactions-and-concurrency.md).
- **El mismo sobre en todas partes.** Una sola forma para éxito y error significa un solo parser en el cliente.

La alternativa descartada fue un controller por entidad con revisiones escritas a mano: más libertad, pero cada módulo se desvía y cualquier revisión se puede olvidar. Mira también el [ADR 0001](../adr/0001-framework-and-app-split.md) y la [visión general de la arquitectura](../ARCHITECTURE.md).

## 5. Qué protege

- **Sin identidad, no se entra.** El JWT y la API key se revisan en un solo middleware, así que una ruta nueva no puede olvidarlos. Una ruta con validación de rol se rechaza sin JWT.
- **Asignación masiva (mass assignment).** `entityFromPostBody` del DTO elige qué campos del cuerpo llegan a la entidad; `user_id` siempre viene del token.
- **Filas de otros usuarios.** Las actualizaciones y los borrados aceptan un *scope* (`where`): cambiar el `id` en la URL no puede alcanzar una fila fuera de él. La respuesta es 404 o 403, nunca los datos del otro usuario.
- **Filtración de información.** Un error del servidor devuelve un texto genérico y una referencia. Las rutas masivas reportan errores por elemento sin texto de la base de datos.
- **Errores comunes que evita:** hacer trabajo antes de `build()`; escribir SQL en un controller (la regla está en [Convenciones](../CONVENTIONS.md)); olvidar el filtro de tenant (el repositorio lo agrega).

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/e2e/AuthAndCrud.e2e.test.ts` | `describeWithDb('e2e: register, activate, login, CRUD, refresh, logout and security cases')`: `the super admin does CRUD and bulk operations on the sample UDC module` (el camino exacto de esta guía), `Another customer cannot read, change or delete those rows` (403), y el código duplicado que no debe filtrar SQL. |
| `test/unit/GenericController.test.ts` | `GenericController + GenericService`: `refuses a role-validated route without JWT`, `sets the owner from the JWT when inserting`, `Update only reaches rows inside the scope of the route filters (404 otherwise)`, `a callback that throws ends in a generic 500, never in an unhandled rejection`. |
| `test/integration/GenericRepository.test.ts` | `Update changes a row inside the scope and refuses one outside it`, `removeByOptions refuses to delete without conditions`, `the connection is a singleton, also for concurrent callers`. |
| `test/unit/Architecture.test.ts` | `nothing in tenshi/ imports from src/...`: el framework nunca depende de la aplicación. |
| `test/unit/OpenApiProbe.test.ts` | La sonda que lee la ruta hasta `build()`. |

## 7. Para entrevistas

**P:** ¿Por qué tienes una capa de service entre el controller y el repositorio?
**R:** El service hace las revisiones (rol, dueño, campos obligatorios, regex) *antes* del trabajo y convierte cada excepción en una respuesta segura. El controller solo orquesta; el repositorio solo habla con la base de datos. Cada uno puede cambiar sin los demás.

**P:** ¿Qué te da el patrón Builder aquí?
**R:** `RequestHandlerBuilder` permite que una ruta declare lo que necesita en una cadena legible. La mayoría de las opciones son opcionales, así que un constructor con 15 parámetros sería ilegible. Además deja que una herramienta (la sonda de OpenAPI) lea la declaración sin ejecutar el trabajo.

**P:** Un usuario cambia `?id=` en una petición de edición por la fila de otro usuario. ¿Qué pasa?
**R:** El repositorio actualiza dentro de un *scope* (los filtros de la ruta más la condición de dueño), así que la fila no se encuentra y la respuesta es 404/403. El id por sí solo nunca da acceso.

**P:** ¿Dónde empiezan las transacciones en una petición?
**R:** Una ruta que llama a `.transactional()` queda envuelta por el controller en una transacción de base de datos. Cualquier repositorio usado durante el trabajo se une a ella. Los errores (HTTP 400 o más, o una excepción) hacen rollback; los eventos esperan al commit.

**P:** ¿Por qué una petición sin sesión responde 401, y una sin la clave de la API 400?
**R:** Sin sesión, con una vencida o con una cerrada es el mismo problema para un cliente: debe entrar (o renovar la sesión con el refresh token), así que todas son un `401` que lo dice. Un `x-api-key` que falta es un error del propio cliente, un problema de validación (`400 Missed Required Header`).

## 8. Pruébalo tú

1. Arranca la aplicación (`npm run dev`, con la base de datos configurada; mira [Primeros pasos](../GETTING-STARTED.md)), inicia sesión como super admin y ejecuta el `curl` de la sección 2. Cambia `type` a `NOPE`: obtienes un 400 (`UDC_TYPE_UNKNOWN`) que apunta a `GET /udc/types`.
2. Ejecuta la prueba unitaria que demuestra las capas sin base de datos:

   ```bash
   npx jest test/unit/GenericController.test.ts --coverage=false
   ```

   Observa la prueba `Update only reaches rows inside the scope of the route filters (404 otherwise)`: el scope es lo que protege las filas de otros usuarios.
3. Abre `tenshi/builtin/udc/routers/UdcRoutes.ts` y busca la ruta `delete`: agrega `setDynamicRoleValidationByEntityField`, la regla del dueño.

---
**Anterior:** [Ruta de aprendizaje](../LEARNING-PATH.md) · **Siguiente:** [Módulos y el generador](modules-and-generator.md) · **Índice:** [Índice de la documentación](../README.md)
