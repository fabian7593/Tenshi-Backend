# Caché

> **Módulos cubiertos:** `cache`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 13 min
> English: [original](../../en/modules/cache.md)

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

Una caché guarda la respuesta de algo lento para que la siguiente petición no repita el trabajo. Tenshi tiene **una sola interfaz de caché con dos drivers**: la memoria del proceso (por defecto, no hay que instalar nada) y Redis (opcional, compartido por todos los procesos).

También tiene una **caché HTTP** (`ETag` y `Cache-Control`, para que un navegador pueda preguntar «¿cambió?» y recibir un `304` vacío) y un pequeño **módulo de administración** `cache` para ver los contadores y para vaciar un namespace. La caché siempre funciona; el módulo solo agrega las rutas de administración.

## 2. Un ejemplo pequeño y completo

**En código.** Un namespace es una caja con nombre donde se guardan entradas. `wrap` significa «dame el valor y, si no está, ejecuta este loader y guarda el resultado».

```ts
import { cacheNamespace } from "@TenshiJS/cache/CacheFactory";

const udc = cacheNamespace("udc", { stamp: "cache:udc" });

// el loader se ejecuta una sola vez, aunque 10 peticiones lo pidan al mismo tiempo (single-flight)
const rows = await udc.wrap("all", 300, () => loadRowsFromDatabase(), { tags: ["udc"] });

// después de un cambio: se borran todas las entradas con ese tag
await udc.invalidateTag("udc");
```

**Desde la API de administración.** Después de unas cuantas lecturas de `GET /udc/get_all`, el administrador mira los contadores:

```bash
curl http://localhost:3000/cache/stats \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "driver": "memory",
    "prefix": "tenshi",
    "namespaces": [
      { "namespace": "ai", "driver": "memory", "hits": 0, "misses": 0, "sets": 0, "deletes": 0,
        "invalidations": 0, "loads": 0, "coalesced": 0, "errors": 0, "hit_rate": 0 },
      { "namespace": "permissions", "driver": "memory", "hits": 2, "misses": 1, "sets": 1, "deletes": 0,
        "invalidations": 0, "loads": 1, "coalesced": 0, "errors": 0, "hit_rate": 0.6666666666666666 },
      { "namespace": "prompts", "driver": "memory", "hits": 0, "misses": 0, "sets": 0, "deletes": 0,
        "invalidations": 0, "loads": 0, "coalesced": 0, "errors": 0, "hit_rate": 0 },
      { "namespace": "udc", "driver": "memory", "hits": 2, "misses": 2, "sets": 2, "deletes": 0,
        "invalidations": 1, "loads": 2, "coalesced": 0, "errors": 0, "hit_rate": 0.5 }
    ]
  },
  "info": "Get Entries Successful"
}
```

| Campo | Significado |
|---|---|
| `driver`, `prefix` | El driver en uso (`memory` o `redis`) y el prefijo que se pone antes de cada llave. |
| `namespace` | Una caja de entradas (`udc`, `permissions`, `ai`, `prompts`...). Los namespaces declarados aparecen antes de su primer uso. |
| `hits` / `misses` | Lecturas respondidas desde la caché / lecturas que necesitaron el loader. |
| `hit_rate` | `hits / (hits + misses)`; es 0 cuando no se leyó nada. |
| `loads` | Cuántas veces se ejecutó de verdad un loader. |
| `coalesced` | Quienes llamaron y esperaron a un loader que ya estaba corriendo (single-flight). |
| `invalidations` | Llamadas a `invalidateTag` y `clear`. |
| `errors` | Fallos del driver que se omitieron (la aplicación sigue funcionando). |

Los contadores son **por proceso**: en un clúster cada proceso tiene los suyos.

**Vaciar un tag de un namespace** (necesita `cache.clear` y siempre queda en la auditoría como `cache.cleared`):

```bash
curl -X DELETE http://localhost:3000/cache/namespaces/udc/tags/probe-tag \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "namespace": "udc", "tag": "probe-tag", "removed": 1 },
  "info": "The cache was cleared"
}
```

`removed` es cuántas entradas se fueron. `DELETE /cache/namespaces/:name` vacía el namespace completo (`tag` y `removed` vuelven como `null`). Un cliente sin el permiso recibe:

```json
{
  "status": { "id": 9, "message": "Forbidden", "http_code": 403 },
  "data": null,
  "info": "This user is not authorized to perform this function"
}
```

**Caché HTTP con un ETag.** Agrega una regla a `CACHE.HTTP.RULES` (sin código y sin reiniciar):

```json
{ "PATH": "/udc/*", "METHODS": ["GET", "HEAD"], "MAX_AGE_SECONDS": 30, "SCOPE": "private", "ETAG": true }
```

Primera petición: `200` con los encabezados `ETag: W/"aHfI0BEeS-PTXwDf2QqAoMPxZL0"` y `Cache-Control: private, max-age=30`. El navegador vuelve a preguntar con `If-None-Match`:

```bash
curl -i http://localhost:3000/udc/get_all?code=colors \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H 'If-None-Match: W/"aHfI0BEeS-PTXwDf2QqAoMPxZL0"'
```

La respuesta es `304` con el mismo `ETag`, `Cache-Control: private, max-age=30` y un **cuerpo vacío**. Si los datos cambiaron, el tag ya no coincide y la respuesta es `200` con el cuerpo nuevo.

## 3. Cómo funciona por dentro

**Las piezas** (todas en `tenshi/cache/`):

| Archivo | Función |
|---|---|
| `ICacheStore.ts` | La interfaz (`get`, `set`, `del`, `wrap`, `invalidateTag`, `clear`, `stats`) y el contrato de los drivers `ICacheBackend`. |
| `CacheStore.ts` | La lógica que no depende del driver: single-flight, tags, TTL, contadores, llaves por organización (tenant) y stamps. |
| `backends/MemoryCacheBackend.ts`, `backends/RedisCacheBackend.ts` | Los dos drivers (patrón Adapter). |
| `CacheFactory.ts` | `startCache`, `cacheNamespace`, `isolatedNamespace`, `defineCacheNamespace`, `cacheStatistics` (patrón Factory). |
| `VersionStamps.ts` | Un número por namespace en la tabla `tenshi_cache_versions`, que sirve para invalidar entre procesos. |
| `middlewares/HttpCacheMiddleware.ts` | `httpCache()` y las reglas de `CACHE.HTTP.RULES`. |
| `builtin/cache/` | El módulo de administración: `GET /cache/stats`, `DELETE /cache/namespaces/:name[/tags/:tag]`. |

**Single-flight (una sola ejecución a la vez).** Si 10 peticiones piden la misma llave que no existe mientras su loader corre, el loader se ejecuta **una vez** y las otras nueve esperan ese resultado. Un loader que lanza un error no guarda nada y el error les llega a todas las que esperan.

```mermaid
sequenceDiagram
    participant A as Petición A
    participant B as Petición B
    participant S as CacheStore.wrap
    participant L as Loader (base de datos)
    A->>S: wrap("all")
    S->>L: ejecuta el loader
    B->>S: wrap("all")
    Note over S: misma llave, loader corriendo: B espera (coalesced)
    L-->>S: filas
    S-->>A: filas (guardadas con ttl y etiquetas)
    S-->>B: las mismas filas
```

**Tags.** Cada entrada puede llevar tags; `invalidateTag("udc")` borra en una sola llamada todas las entradas con ese tag.

**Invalidación entre procesos.** Con el driver de memoria, cada proceso de PM2/clúster tiene su propia memoria. Cuando el proceso 1 invalida un namespace, llama a `bumpStamp` (versión + 1 en la base de datos) y vacía su propia copia. Los otros procesos comparan el stamp como mucho cada `CACHE.STAMP_CHECK_SECONDS` (1 s) y vacían la suya cuando el número cambió. No hace falta un broker de mensajes. Con Redis todos los procesos ya comparten la misma memoria, así que no se comparan stamps. Mira el [ADR 0015](../adr/0015-cross-process-invalidation-stamps.md).

**Namespaces por organización (tenant).** Un namespace creado con `tenant: true` pone la organización de la petición en cada llave y en cada tag ([multi-tenant](multi-tenant.md)).

**Un driver que falla nunca rompe a quien llama.** Una lectura que falla cuenta como un miss; una escritura que falla se omite. **Las invalidaciones son distintas**: si borrar falla, el error se lanza, porque servir datos viejos en silencio es peor que un error.

**Dónde la usa Tenshi:**

- Permisos y planes: una memoria privada dentro del proceso con stamps (`permissions`, `plans`), porque son estructuras con Maps que se leen en cada petición.
- Listas de UDC (`get_all` y su conteo): tag `udc`, stamp `cache:udc`, se vacían después del commit de cada cambio y nunca se leen dentro de una transacción. `UDC.CACHE_SECONDS` (300) lo controla; 0 la apaga.
- Respuestas de IA, **opt-in en cada llamada**: `ai.chat(request, { cache: { ttlSeconds: 3600, promptVersion: "faq-v3" } })`. La llave incluye el modelo, la versión del prompt y el usuario (o la organización con `share: "organization"`). Un hit no reserva créditos ni escribe una fila en `ai_usage` ([créditos](credits.md)).
- **No** se usa para la revocación de tokens y sesiones: eso es seguridad con lecturas síncronas y queda como estaba.

**Reglas de la caché HTTP.** Para una respuesta GET/HEAD con estado 2xx: agrega un `ETag` débil (un hash del cuerpo), responde `304` cuando `If-None-Match` coincide y pone `Cache-Control`. Los errores siempre llevan `no-store`. Una petición con JWT o API key **nunca** es `public`, diga lo que diga la regla. Sin una regla no se agrega nada (el ETag implícito de Express está apagado).

**Configuración** (mira [CONFIGURATION](../CONFIGURATION.md)):

| Clave | Por defecto | Significado |
|---|---|---|
| `CACHE.DRIVER` | `"memory"` | `"memory"` o `"redis"` (necesita el paquete opcional `ioredis`). Requiere reiniciar. |
| `CACHE.PREFIX` | `"tenshi"` | Prefijo de cada llave; dos aplicaciones en un mismo Redis nunca se encuentran. |
| `CACHE.DEFAULT_TTL_SECONDS` | `300` | TTL cuando el código no lo indica (0 = nunca vence). |
| `CACHE.MAX_KEYS` | `10000` | Límite del driver de memoria; cuando se llena, salen las entradas más viejas (0 = sin límite). |
| `CACHE.STAMP_CHECK_SECONDS` | `1` | Cada cuánto compara stamps un proceso. |
| `CACHE.REDIS.URL` | `""` | Se define con la variable de entorno `TENSHI_REDIS_URL`, nunca en el archivo. |
| `CACHE.HTTP.RULES` | `[]` | Las reglas de ETag / Cache-Control (`PATH`, `METHODS`, `MAX_AGE_SECONDS`, `SCOPE`, `ETAG`). |
| `UDC.CACHE_SECONDS` | `300` | Caché de las listas de UDC. |

Rutas y permisos: `GET /cache/stats` necesita `cache.read`; las dos rutas `DELETE` necesitan `cache.clear`. El rol de administrador recibe ambos. `MODULES.cache` viene activado por defecto; si lo apagas, esas rutas responden 404.

Redis es opcional: si `CACHE.DRIVER` es `"redis"` y falta el paquete, la URL o el servidor, la aplicación se detiene al arrancar con un mensaje claro, y la URL nunca se escribe en él ([ADR 0020](../adr/0020-optional-dependencies.md)).

### El cliente de Redis

El driver de Redis usa `ioredis` 5 (dependencia opcional): `lazyConnect`, una `retryStrategy` que se rinde y un `PING` al arrancar, así que un arranque contra un servidor caído falla al instante con un mensaje claro. Una dirección `rediss://` en `CACHE.REDIS.URL` activa TLS. ioredis 6 es la línea actual; Tenshi no se ha movido a ella porque la suite no tiene un Redis real para probar el cambio.

## 4. Por qué se hizo así

**Decisión: una interfaz, dos drivers.** El código usa `cacheNamespace(...)` y nunca sabe si por debajo hay memoria o Redis. Mira el [ADR 0010](../adr/0010-cache-store-abstraction.md).

- *Descartado:* usar `node-cache` directamente en todas partes (cada módulo tenía su propia caché con su propia invalidación) o exigir Redis a todo el mundo.
- *Costo:* una capa delgada, y los valores deben ser datos JSON simples (el driver de memoria guarda el objeto mismo, así que nunca debes modificar lo que recibiste).

**Decisión: memoria por defecto, Redis opcional.** Un desarrollador nuevo corre el proyecto sin instalar nada. El precio es que un clúster necesita los stamps para mantener sincronizados los procesos (una pequeña lectura a la base de datos por segundo por namespace); Redis elimina esa necesidad.

**Decisión: stamps en la base de datos en vez de un bus de mensajes.** La base de datos ya está ahí y un número basta para decir «algo cambió». *Costo:* la invalidación llega a los otros procesos en unos `STAMP_CHECK_SECONDS`, no al instante.

**Decisión: la revocación de tokens se queda fuera de la caché nueva.** Es una regla de seguridad con lecturas síncronas y pruebas que deben pasar sin cambios; moverla no daba ganancia y sí un riesgo.

**Decisión: la caché de IA es opt-in.** La misma pregunta puede necesitar legítimamente una respuesta fresca, y una respuesta en caché debe incluir la versión del prompt, o una respuesta vieja sobreviviría a un cambio del prompt.

## 5. Qué protege

- **Estampida (thundering herd):** el single-flight evita que 100 peticiones ejecuten la misma consulta lenta cuando vence una llave muy usada.
- **Datos viejos después de un cambio:** tags, stamps e invalidación después del **commit** (no antes: un cambio revertido deja la caché intacta). Riesgo que queda: una lectura que empezó antes de un commit puede guardar datos viejos hasta que termine el TTL.
- **Fugas de datos entre organizaciones y usuarios:** los namespaces por organización incluyen la organización; las respuestas de IA son para quien preguntó (el usuario, por defecto); una petición con JWT o API key nunca se marca como `public`, así que un proxy compartido no puede guardar una respuesta personal.
- **Que un fallo de la caché tumbe la aplicación:** los errores del driver al leer y escribir se omiten y se cuentan en `errors`.
- **Memoria sin límite:** `MAX_KEYS` y el TTL.
- **Secretos en los logs:** la URL de Redis nunca aparece en un mensaje de error.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/Cache.test.ts` | `single-flight: 10 callers of the same empty key run the loader once`; `tags: invalidateTag removes every entry with the tag and only those`; `keeps the organizations apart in a tenant namespace`; `describe('a failing driver never breaks the caller')`; `describe('two processes of a cluster ...')`. |
| `test/unit/CacheFactory.test.ts` | `chooses redis only when asked`; `stops the start when the package ioredis is not installed`; `stops the start when the server cannot be reached, without writing the address`. |
| `test/unit/CacheAI.test.ts` | `a cached answer holds no credits and charges none`; `is for who asked: another user, another organization, another prompt version...`. |
| `test/unit/HttpCache.test.ts` | `answers 304 when If-None-Match has the ETag`; `a request with a JWT, an API key or a user known to the server is never answered as public`. |
| `test/integration/Cache.test.ts` | `a change in one process empties the others at their next call, with no message between them`; `a change inside a transaction empties the lists after its commit, never before`. |
| `test/e2e/Cache.e2e.test.ts` | `the admin sees the counters of every namespace; a client and a visitor cannot`; `the admin empties a namespace or one tag of it, and it is audited`; el bloque `ETag and Cache-Control by route`. |

## 7. Para entrevistas

**P:** ¿Qué es el single-flight y por qué importa?
**R:** Cuando falta una llave muy popular, solo una de las llamadas ejecuta el loader y las demás esperan su resultado. En Tenshi lo hace `wrap`, y la prueba con 10 llamadas muestra que el loader corre una sola vez. Evita una estampida sobre la base de datos.

**P:** ¿Cómo invalidas una caché que vive en la memoria de varios procesos?
**R:** Con un stamp de versión en la base de datos. El proceso que cambia los datos sube el número y limpia su copia; los otros comparan el número cada segundo y limpian la suya. Con Redis la memoria es compartida, así que no hace falta el stamp.

**P:** ¿Qué es un ETag y qué ahorra un 304?
**R:** Un ETag es una huella digital del cuerpo de la respuesta. El navegador la devuelve en `If-None-Match`; si coincide, el servidor responde 304 sin cuerpo y se ahorra ancho de banda. Tenshi construye ETags débiles a partir de un hash del cuerpo y solo para las rutas que tienen una regla.

**P:** ¿Por qué una respuesta personal nunca lleva `Cache-Control: public`?
**R:** Una caché compartida (un proxy o una CDN) podría servir los datos de un usuario a otro. Tenshi fuerza `private` cuando la petición trae un JWT o una API key, diga lo que diga la regla.

**P:** ¿Qué pasa si Redis se cae?
**R:** Las lecturas cuentan como misses y las escrituras se omiten, así que la aplicación sigue funcionando y consulta la base de datos. Las invalidaciones no se omiten: lanzan un error, porque servir datos viejos en silencio es peor.

## 8. Pruébalo tú

Corre las pruebas unitarias de la caché (no necesitas base de datos):

```bash
npx jest test/unit/Cache.test.ts test/unit/HttpCache.test.ts
```

Observa `single-flight: 10 callers of the same empty key run the loader once` en la lista de pruebas que pasan. Luego arranca la aplicación, lee `GET /udc/get_all` dos veces con un token de administrador y llama a `GET /cache/stats`: en el namespace `udc`, `hits` habrá subido. Agrega una regla a `CACHE.HTTP.RULES` como se mostró arriba (el archivo se recarga en caliente) y repite la petición con `If-None-Match` para ver el `304`.

---
**Anterior:** [Créditos de IA](credits.md) · **Siguiente:** [Cola y trabajos](queue-and-jobs.md) · **Índice:** [Índice de la documentación](../README.md)
