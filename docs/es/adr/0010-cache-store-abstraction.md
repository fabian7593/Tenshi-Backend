# 0010. Una abstracción de almacén de caché (memoria o Redis)

> English: [docs/en/adr/0010-cache-store-abstraction.md](../../en/adr/0010-cache-store-abstraction.md)

**Estado:** aceptada

## Contexto

Varias partes de Tenshi guardan datos en caché (listas UDC, respuestas de IA, permisos, planes). Cada una tenía su propia caché pequeña. Algunos despliegues usan un solo proceso, otros un clúster, y algunos quieren Redis. Redis no debe volverse un requisito.

## Decisión

- Una sola interfaz, **`ICacheStore`** (`tenshi/cache`), implementada por `CacheStore` sobre un **adaptador de backend** (`ICacheBackend`): `MemoryCacheBackend` (el predeterminado, node-cache con un índice de etiquetas y `MAX_KEYS`) o `RedisCacheBackend` (`CACHE.DRIVER = "redis"`, `TENSHI_REDIS_URL`).
- `CacheStore` añade **single-flight** (una sola ejecución a la vez: si varias peticiones fallan a la vez en la misma llave, el cargador corre una sola vez), etiquetas, TTL, estadísticas y **llaves que incluyen la organización** para los datos de un tenant.
- Si el driver falla al leer o escribir, se trata como un fallo de caché («cache miss»); **las invalidaciones sí propagan los errores**.
- `ioredis` es una **dependencia opcional**, que se carga solo con el driver de Redis. Si falta el paquete, la URL o el servidor, el arranque se detiene con un mensaje claro que nunca imprime la URL.
- Los permisos y los planes siempre usan memoria por proceso (son `Map`s que se leen en cada petición); su invalidación entre procesos usa [version stamps](0015-cross-process-invalidation-stamps.md). Con Redis, los stamps no se comparan en espacios de nombres compartidos, porque el almacén ya es compartido.
- **Las cachés de revocación de tokens y sesiones siguen separadas** (`nodeCacheUtils`, `SessionActivity`): son decisiones de seguridad con lecturas síncronas, y moverlas a la abstracción no dio ningún beneficio y sí algo de riesgo.
- La caché HTTP (ETag y `Cache-Control`) es **opt-in por ruta o regla**; el ETag implícito de Express está apagado. Una petición con JWT o API key nunca se marca como `public`; los errores son `no-store`.

## Alternativas consideradas

- **Usar Redis directamente en todas partes.** Vuelve obligatorio a Redis y complica las pruebas.
- **Mantener una caché ad hoc por función.** Errores duplicados (sin single-flight, sin llaves seguras por tenant).
- **Una librería de terceros tipo cache-manager.** Otra dependencia para una superficie pequeña que necesitamos controlar (tenant, stamps, etiquetas).

## Consecuencias

- Una lectura que empezó antes de un commit puede guardar datos viejos en caché hasta que venza su TTL (300 s por defecto para UDC).
- Los contadores de `/cache/stats` son por proceso.
- Dos mecanismos quedan separados a propósito (las cachés de revocación y `ICacheStore`).

## Guías y pruebas relacionadas

- [Caché](../modules/cache.md), [Multi-tenant](../modules/multi-tenant.md), [ADR 0020](0020-optional-dependencies.md)
- `test/unit/Cache.test.ts`, `test/unit/CacheFactory.test.ts`, `test/unit/HttpCache.test.ts`, `test/integration/Cache.test.ts`, `test/e2e/Cache.e2e.test.ts`
