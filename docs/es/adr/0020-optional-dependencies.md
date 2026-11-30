# 0020. Las dependencias pesadas o poco usadas son opcionales

> English: [docs/en/adr/0020-optional-dependencies.md](../../en/adr/0020-optional-dependencies.md)

**Estado:** aceptada

## Contexto

Tenshi se integra con muchas cosas (Redis, S3, lectura de PDF, un modelo local de embeddings, Swagger UI). La mayoría de los proyectos usa solo unas pocas. Instalar todo para todos vuelve las instalaciones lentas y grandes (un runtime nativo pesa cientos de MB), agranda la superficie de la cadena de suministro y puede traer licencias que un equipo no quiere.

## Decisión

- Los paquetes que solo necesitan algunos proyectos son **opcionales**, y el código los carga **solo cuando se usa la función**, con un error claro si el paquete falta:

  | Paquete | Para qué se usa | Cómo se declara |
  |---|---|---|
  | `ioredis` | Caché con Redis (`CACHE.DRIVER = "redis"`) | `optionalDependencies` |
  | `@tus/server`, `@tus/file-store`, `@tus/s3-store` | subidas reanudables | `optionalDependencies` |
  | `unpdf`, `mammoth` | extracción de texto de PDF y DOCX | `optionalDependencies` |
  | `swagger-ui-dist` | `/docs` en desarrollo | `optionalDependencies` |
  | `@huggingface/tokenizers` | tokenizador de los embeddings locales | `optionalDependencies` |
  | `onnxruntime-node` | runtime del modelo local de embeddings (grande, nativo) | dependencia **par** opcional (`peerDependenciesMeta`) |

- `npm ci --omit=optional` da una instalación más pequeña; una función que necesita un paquete que falta responde con un mensaje que nombra el paquete (por ejemplo, Redis detiene el arranque, las rutas tus responden 503, `/docs` responde 404 con el motivo y `/openapi.json` sigue funcionando).
- **`pm2` no es una dependencia en absoluto**; lo instala quien lo quiera ([ADR 0016](0016-native-cluster-pm2-optional.md)).
- Una dependencia nueva debe justificarse: licencia compatible con Apache-2.0, tamaño y si puede ser opcional. Es preferible unas pocas líneas de código propio a un paquete (el protocolo MCP y el cliente TypeScript se escribieron internamente por esta razón).
- Los dobles de prueba reemplazan toda integración opcional, así que la suite de pruebas por defecto no necesita ninguna.
- Los drivers de base de datos (`mysql2`, `pg`, `mssql`) y `bcrypt` son dependencias normales porque la fábrica («Factory») y el módulo de autenticación las necesitan en toda instalación.

## Alternativas consideradas

- **Todo como dependencia normal.** Es simple, pero con instalaciones grandes y una superficie de ataque mayor.
- **Paquetes separados por integración (un monorepo de plugins).** Límites más limpios, mucho más trabajo de publicación.
- **Pedir a los usuarios que instalen el paquete a mano, sin declararlo.** Versiones que se desalinean y sin el hash del lockfile.

## Consecuencias

- Cada función opcional necesita un `require`/`import` perezoso, un camino de error claro y una prueba de ese camino.
- `npm audit` y el lockfile siguen cubriendo los paquetes opcionales (sus hashes están fijados).
- La imagen de Docker instala los paquetes opcionales, salvo que se construya con `npm ci --omit=optional`.
- Algunos paquetes opcionales tienen scripts de instalación (por ejemplo, `onnxruntime-node` puede descargar binarios extra en algunas plataformas): revísalos antes de producción.

## Guías y pruebas relacionadas

- [Caché](../modules/cache.md), [Subidas de archivos](../modules/uploads.md), [Embeddings, RAG y coincidencia semántica](../modules/embeddings-and-rag.md), [Despliegue](../DEPLOYMENT.md), [Configuración](../CONFIGURATION.md)
- `test/unit/OwaspLlmTop10.test.ts` (supply-chain rules), `test/unit/Cache.test.ts`, `test/unit/NativeCluster.test.ts`
