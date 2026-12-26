# Arquitectura

> English: [docs/en/ARCHITECTURE.md](../en/ARCHITECTURE.md)

Tenshi es un backend en capas con Express 5 + TypeORM 0.3 escrito en TypeScript, para Node.js 22.13 o más nuevo. Esta página es el mapa: qué hay en el repositorio, cómo viaja una petición, cómo se cargan los módulos y dónde vive cada pieza grande. Cada parte enlaza a una guía que va más a fondo.

## Contenido

- [1. Visión general](#1-visión-general)
- [2. Estructura del repositorio](#2-estructura-del-repositorio)
- [3. Las capas](#3-las-capas)
- [4. Registro de módulos y secuencia de arranque](#4-registro-de-módulos-y-secuencia-de-arranque)
- [5. Multi-tenant](#5-multi-tenant)
- [6. Eventos y la cola](#6-eventos-y-la-cola)
- [7. Caché](#7-caché)
- [8. La capa de IA](#8-la-capa-de-ia)
- [9. Generación del contrato](#9-generación-del-contrato)
- [10. API pública](#10-api-pública)
- [11. Reglas de la arquitectura](#11-reglas-de-la-arquitectura)
- [12. Qué leer después](#12-qué-leer-después)

## 1. Visión general

```mermaid
flowchart TD
    Client["Cliente<br/>web, móvil, cliente MCP, Postman"] --> MW["Middlewares<br/>request id, CORS, mantenimiento, JSON, helmet,<br/>rate limit, JWT + API key"]
    MW --> Routes["Rutas<br/>GenericRoutes de cada módulo"]
    Routes --> Builder["RequestHandlerBuilder"]
    Builder --> Ctl["Controller"]
    Ctl --> Svc["GenericService"]
    Svc --> Repo["GenericRepository"]
    Repo --> Adp["Adaptador<br/>TypeORM, el motor de DB.TYPE"]
    Adp --> DB[("Base de datos")]
    Svc -. eventos después del commit .-> Bus["EventBus"]
    Bus --> Aud["Auditoría"]
    Bus --> Q["Cola durable<br/>tabla jobs"]
    Q --> Wrk["Workers<br/>cada proceso"]
    Ctl -. proveedores .-> Fac["Fábricas<br/>IA, email, archivos, OAuth, pagos"]
```

Tres ideas explican la mayor parte del diseño:

- **Un framework y una aplicación.** `tenshi/` es el framework; `src/` es solo tu aplicación. El framework nunca importa desde `src/`. ([ADR 0001](adr/0001-framework-and-app-split.md))
- **Todo es un módulo.** Una función se declara una sola vez con `defineModule` y se enciende en `MODULES`. ([ADR 0008](adr/0008-modules-as-single-source-of-truth.md))
- **Clases genéricas más declaraciones.** Las rutas declaran lo que necesitan; el controller, el service y el repositorio genéricos hacen el trabajo. Tú escribes solo lo que es especial. ([guía](core/request-lifecycle.md))

## 2. Estructura del repositorio

```text
tenshi/                  el framework (todo lo que Tenshi trae a cualquier proyecto)
  app/                   App.ts (createApp, TenshiMain, Shutdown), Composition.ts, Entities.ts
  builtin/<module>/      los módulos que vienen con Tenshi: rutas, controllers, services, DTOs
  entity/                las entidades TypeORM del framework
  migrations/            las migraciones del framework (una carpeta por módulo)
  generics/              RequestHandlerBuilder, GenericController, GenericService, GenericRepository
  modules/               defineModule, ModuleRegistry, ModuleRoutes, ModuleStateRepository
  middlewares/           StartMiddleware (JWT + API key), rate limit, CORS, mantenimiento, errores
  persistance/           adaptadores de base de datos, Transaction, TransactionScope, ejecutor de migraciones
  config/                ConfigManager, StartupGuard, recarga en caliente, lector de .env
  events/  queue/  jobs/ EventBus, JobQueue + JobWorker, JobScheduler (cron)
  cache/  tenancy/  rbac/  security/  audit/  privacy/
  ai/  embeddings/  matching/  mcp/  oauth/  payments/  billing/  credits/  webhooks/  uploads/
  openapi/               registro de rutas, sonda (probe), constructor de OpenAPI
  cli/  seeds/           CLIs y seeds (los ejecutan los scripts de npm)
  aliases.ts  index.ts   los alias de rutas y el punto de entrada público
src/                     solo la aplicación
  server.ts              el arranque: node build/src/server.js
  appModules.ts          la composición: qué módulos existen y en qué orden
  modules/  entity/  migrations/  prompts/  seeds/   tu código (cada carpeta tiene un README)
automation/              herramientas de desarrollo: el generador, el instalador, los generadores del contrato
test/  docs/  client/    pruebas, documentación, el cliente TypeScript generado
```

Las dos carpetas en una tabla:

| Carpeta | Qué es | Quién la cambia |
|---|---|---|
| `tenshi/` | El framework: el núcleo, `tenshi/builtin/` (usuarios, roles, facturación, IA, archivos subidos...), sus entidades, migraciones, CLIs, seeds, plantillas y mensajes. No sabe nada de tu negocio. | Pocas veces: cuando mejoras el framework. |
| `src/` | Tus módulos, entidades, migraciones, prompts y seeds, `appModules.ts` y `server.ts`. | Todos los días. |

Reglas que las mantienen separadas:

- `tenshi/` nunca importa desde `src/`, `@modules/*`, `@index/*`, `@entity/*` ni `@data/*`. El único vínculo es una convención de rutas: `tenshi/app/Composition.ts` carga `src/appModules`. `test/unit/Architecture.test.ts` lo hace cumplir y ESLint lo repite.
- El alias `@TenshiJS/*` apunta a `tenshi/`; `@modules/*`, `@entity/*`, `@index/*`, `@data/*` apuntan dentro de `src/`. `tsconfig.json`, `jest.config.js` y `tenshi/aliases.ts` deben mantenerse sincronizados (una prueba lo revisa).
- Un módulo incluido que quieras cambiar no se edita: cópialo a `src/modules` como un módulo propio, o extiéndelo desde ahí.

## 3. Las capas

| Capa | Dónde | Por qué existe |
|---|---|---|
| **Middlewares** | `tenshi/middlewares`, montados en `tenshi/app/App.ts` | La seguridad de **cada** petición vive en un solo lugar; una ruta nueva no puede olvidarla. |
| **Rutas** | `tenshi/builtin/<m>/routers`, `src/modules/<m>/routers` | Un archivo muestra cada endpoint y sus reglas. |
| **RequestHandlerBuilder** | `tenshi/generics/RequestHandler` | Una ruta *declara* lo que necesita; las revisiones corren igual en todas partes. |
| **Controller** | `tenshi/generics/Controller` | Convierte una petición en una respuesta. `GenericController` tiene get, get_all, add, edit, delete y las versiones masivas. |
| **Service** | `tenshi/generics/Services/GenericService.ts` | Hace las revisiones antes del trabajo y convierte cada error en una respuesta segura. |
| **Repositorio** | `tenshi/generics/Repository/GenericRepository.ts` | La única capa que habla con la base de datos; las actualizaciones aceptan un *scope*; se une a la transacción en curso; filtra por tenant. |
| **Adaptadores** | `tenshi/persistance`, `ai/providers`, `payments/providers`... | Esconden a un proveedor detrás de una interfaz; cambiarlo es configuración. |

Un recorrido de una petición con respuestas reales está en [Capas y una petición de principio a fin](core/request-lifecycle.md). Cada respuesta tiene el mismo sobre (envelope):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "id": 7 },
  "info": "Insert Entry Successful"
}
```

`pagination` aparece solo en las listas. Los errores mantienen la forma con `data: null`; un error del servidor responde un texto genérico más una referencia de error, y los detalles enmascarados van solo al log. Códigos: **400** validación (también un encabezado que falta), **401** token inválido o revocado, **402** no hay suficientes créditos de IA, **403** sin permiso, **404** no encontrado o módulo apagado, **409** conflicto, **422** idempotency key reutilizada con otro cuerpo, **429** límite de peticiones («rate limit»), **503** mantenimiento o apagándose.

## 4. Registro de módulos y secuencia de arranque

Un módulo se declara una sola vez ([guía](core/modules-and-generator.md)). `src/appModules.ts` los lista; al importarlo se registran en `moduleRegistry`. El registro distingue **on** (encendido, por configuración), **installed** (instalado, sus tablas existen), **loaded** (cargado, este proceso registró sus entidades) y **active** (activo, cargado y encendido).

```mermaid
flowchart TD
    S["src/server.ts<br/>alias, manejadores de error, señales"] --> M["TenshiMain()"]
    M --> C["createApp()"]
    C --> G["assertSafeProductionConfig<br/>moduleRegistry.assertConfiguration"]
    G --> T["fixTenancyModeAtStart<br/>startCache"]
    T --> D["Database.getInstance(entidades de los módulos encendidos o instalados)<br/>migraciones de esos módulos"]
    D --> W["avisos, registerReactions<br/>suscriptores, manejadores de cola, privacidad"]
    W --> E["Express: middlewares, luego<br/>mountModuleRoutes: health primero, el resto después de la seguridad"]
    E --> N["RouteNotFound, ErrorHandler"]
    N --> L["server.listen"]
    L --> J["registerJobs, startJobs<br/>startQueueWorker, recarga en caliente"]
    J --> R["signalReady (cluster)"]
```

El orden dentro de `createApp` (`tenshi/app/App.ts`):

1. Guardia de producción (rechaza secretos vacíos o de desarrollo) y reglas de módulos (un módulo que necesita otro apagado detiene el arranque con lo que hay que cambiar).
2. Modo de tenancy fijado por toda la vida del proceso; se inicia el driver de caché.
3. La conexión a la base de datos, con las entidades de los módulos encendidos o instalados; sus migraciones cuando `DB.MIGRATIONS_RUN` es true.
4. `registerReactions()`: suscriptores, manejadores de cola y manejadores de privacidad de los módulos cargados.
5. Middlewares en orden: request id, encabezado de apagado, CORS, **`/health` y `/ready`**, mantenimiento, parsers del cuerpo, helmet, rate limit, `StartMiddleware` (JWT y API key), logging, reglas de caché HTTP.
6. Las rutas de los módulos (cada una detrás de una compuerta que responde 404 mientras su módulo está apagado), tus rutas extra, no encontrado (not-found), manejador de errores.

Luego `TenshiMain` empieza a escuchar, inicia los jobs cron (en un cluster, solo el primer proceso), el worker de la cola (todos los procesos) y la recarga en caliente de la configuración. `Shutdown` corre en reversa: `/ready` responde 503, el servidor deja de aceptar, los jobs y el worker terminan, los eventos se vacían, la caché y el pool se cierran.

El cluster es nativo por defecto (`scripts/native-cluster.js`) y usa pm2 solo si lo instalaste ([ADR 0016](adr/0016-native-cluster-pm2-optional.md), [Despliegue](DEPLOYMENT.md)).

## 5. Multi-tenant

`TENANCY.MODE` es `single` (por defecto) o `multi`. El **esquema es el mismo** en ambos: las tablas de tenant siempre tienen un `tenant_id` que acepta nulos, así que cambiar de modo es un cambio de datos, no de esquema ([ADR 0003](adr/0003-same-schema-single-and-multi-tenant.md)).

- Un módulo lista sus entidades de tenant en `tenantEntities`. `GenericRepository` llena y filtra la columna del tenant usando la organización guardada en un `AsyncLocalStorage` (`tenshi/tenancy/TenantContext.ts`).
- El filtro **falla cerrado** («fail closed»): sin una organización en modo multi, una consulta se rechaza, y ni siquiera el super admin ve otra organización a menos que entre a ella o use `withoutTenant("reason")` ([ADR 0018](adr/0018-tenant-filter-fails-closed.md)).
- Los jobs y los webhooks corren con `runWithTenant(<organization>)` o `withoutTenant("reason")`.
- Un usuario tiene un solo rol ([ADR 0002](adr/0002-one-role-per-user.md)); en modo multi el rol efectivo viene de la membresía en la organización del token. Cambiar de organización abre una sesión nueva.
- Las cachés y las llaves de datos de tenant llevan la organización.

Guía: [Multi-tenant (organizaciones)](modules/multi-tenant.md).

## 6. Eventos y la cola

- **EventBus** (`tenshi/events`): tipado, dentro del proceso. Los suscriptores son `sync` (el que publica espera) o `async` (en segundo plano). El error de un suscriptor nunca rompe la petición. Dentro de una transacción, `publish` espera al commit y se descarta en un rollback.
- **Suscriptores durables** (`eventBus.onDurable`) convierten un evento en un job de la **cola** (`tenshi/queue`, tabla `jobs`): reintentos con espera creciente («backoff») exponencial y jitter, un «lease» (reserva con tiempo límite) para que el job de un worker muerto se tome otra vez, un estado «dead» que un admin puede reintentar, y idempotency keys. Los manejadores deben ser idempotentes.
- **Jobs** (`tenshi/jobs/JobScheduler.ts`) son tareas cron declaradas por los módulos; se saltan su ejecución mientras el módulo está apagado.
- **Webhooks** usan la cola para la entrega y una guardia SSRF para los destinos.

Guías: [Cola y jobs](modules/queue-and-jobs.md), [Webhooks](modules/webhooks.md), [Transacciones y concurrencia](core/transactions-and-concurrency.md).

## 7. Caché

`tenshi/cache` tiene una sola interfaz, `ICacheStore`, sobre un adaptador de backend (`MemoryCacheBackend`, y `RedisCacheBackend` cuando `CACHE.DRIVER` es `redis`; `ioredis` es una dependencia opcional). `CacheStore` agrega **single-flight** (una sola ejecución a la vez: un solo loader por llave), tags, TTL, estadísticas y llaves que conocen la organización ([ADR 0010](adr/0010-cache-store-abstraction.md)).

Los permisos y los planes se guardan en caché por proceso y se invalidan entre procesos con **sellos de versión** en la base de datos ([ADR 0015](adr/0015-cross-process-invalidation-stamps.md)). La caché de revocación de tokens y sesiones es separada a propósito: una decisión de seguridad con lecturas síncronas. El caché HTTP (ETag, Cache-Control) es opcional por ruta. Guía: [Caché](modules/cache.md).

## 8. La capa de IA

```mermaid
flowchart LR
    App["Tu código o una ruta"] --> AC["AIClient"]
    AC --> GI["Guardrails de entrada"]
    GI --> CR["Reserva de créditos<br/>402 cuando no hay"]
    CR --> F["AIProviderFactory<br/>perfil"]
    F --> P["IAIProvider<br/>compatible con OpenAI, Ollama, Anthropic, Gemini, Fake"]
    P --> GO["Guardrails de salida"]
    GO --> U["Uso + liquidación en el ledger"]
```

- `tenshi/ai`: `AIClient` (chat, salida estructurada, streaming, caché opcional), proveedores detrás de `IAIProvider`, «guardrails» (barreras de seguridad; OWASP LLM Top 10), el **registro de prompts** con versiones y A/B ([ADR 0013](adr/0013-prompt-registry-and-ab-testing.md)), herramientas y el ciclo de herramientas, **agentes** con ejecuciones que se pueden reanudar ([ADR 0011](adr/0011-resumable-agent-runs.md)), RAG (`tenshi/ai/rag`) y uso.
- `tenshi/credits`: un «ledger» (libro de movimientos, solo se agregan filas), reservas y lotes; sin créditos significa 402 ([ADR 0006](adr/0006-append-only-credit-ledger.md), [ADR 0007](adr/0007-402-insufficient-credits.md)).
- `tenshi/embeddings`: un modelo ONNX local o el proveedor de IA; los vectores se guardan como BLOBs y se buscan de forma exacta ([ADR 0012](adr/0012-exact-vector-search.md)).
- `tenshi/mcp`: un servidor MCP cuyas herramientas son *rutas declaradas* ([ADR 0014](adr/0014-mcp-tools-are-declared-routes.md)) y un cliente MCP con una lista de permitidos («allow-list») congelada.

Guías: [IA y agentes](modules/ai-and-agents.md), [Embeddings, RAG y matching semántico](modules/embeddings-and-rag.md), [Guardrails](modules/guardrails.md), [MCP](modules/mcp.md), [Prompts y evals](modules/prompts-and-evals.md), [Créditos de IA](modules/credits.md).

## 9. Generación del contrato

La descripción de la API se **genera desde el código**, nunca se escribe a mano ([ADR 0017](adr/0017-contract-generated-from-code.md)).

```mermaid
flowchart LR
    R["Rutas de cada módulo<br/>(todos los módulos encendidos)"] --> P["RouteProbe<br/>ejecuta cada ruta hasta build()"]
    P --> C["RouteCollector<br/>permiso, cuerpo, respuesta"]
    E["Entidades<br/>decoradores de TypeORM"] --> B
    C --> B["OpenApiBuilder"]
    B --> O["openapi.json"]
    O --> PM["Colección de Postman<br/>+ entorno"]
    O --> TS["client/tenshi-client.ts"]
```

`npm run contract` escribe `openapi.json`, la colección de Postman y el cliente TypeScript; `npm run contract -- --check` falla si alguno está desactualizado (una prueba hace lo mismo). En desarrollo `/openapi.json` y `/docs` están abiertos; en producción `/openapi.json` sirve el archivo generado y está apagado o protegido por configuración. Regla para las rutas: **construye primero el `RequestHandlerBuilder`**, y marca las rutas de protocolo con `noProbe()`. Guía: [OpenAPI, Postman y el cliente TypeScript](modules/openapi-and-generator.md).

## 10. API pública

Lo que una aplicación puede importar es lo que exportan `tenshi/index.ts` y el `index.ts` de cada carpeta, más los archivos que se importan por alias (`@TenshiJS/consts/Const`, `@TenshiJS/utils/*`, `@TenshiJS/generics/*`, `@TenshiJS/entity/*`, `@TenshiJS/errors/*`, `@TenshiJS/modules/defineModule`). Todo lo demás es interno y puede cambiar.

| Punto de entrada | Qué te da |
|---|---|
| `tenshi/index.ts` | `createApp`, `TenshiMain`, `Shutdown`, `config`, `TenshiAppOptions`, `express`, `Router`, `JWTObject`, `HttpAction`, utilidades de log |
| `tenshi/modules` | El kit para un módulo: `RequestHandlerBuilder`, `GenericController`, `GenericRepository`, `GenericRoutes`, `getUrlParam`, tipos |
| `tenshi/generics` | Tipos de las capas: `RequestHandler`, `IRequestHandlerBuilder`, `IAdapterFromBody`, `Repository`, `EntityManager`, `Database` |
| `tenshi/events` | `eventBus`, `EventBus`, tipos del cuerpo (payload) de eventos, `eventContextOf`, `systemContext` |
| `tenshi/queue` | `jobQueue`, `JobWorker`, `JobHandler`, `PermanentJobError`, `backoffDelayMs` |
| `tenshi/audit` | `recordAudit`, `registerAuditSubscribers`, `purgeOldAuditLogs` |
| `tenshi/ai` | `AIClient`, `getAIClient`, proveedores, `prompts`, guardrails (`registerGuardrail`), agentes (`runAgent`, `Orchestrator`, `registerAgentRun`), RAG (`ragService`), medidor de créditos, registradores de uso |
| `tenshi/mcp` | Errores y constantes de MCP, catálogo de herramientas, utilidades de herramientas externas |
| `tenshi/oauth` | `OAuthProviderFactory`, proveedores, PKCE, `verifyIdToken` |
| `tenshi/payments` | `paymentServices`, `registerPayments`, jobs, conciliación |
| `tenshi/webhooks` | `signWebhook`, `verifyWebhookSignature`, `WebhookService` |
| `tenshi/builtin/<module>` | Los controllers, DTOs y entidades de ese módulo incluido, por ejemplo `UdcController`, `UdcDTO`, `JWTService`, `UserRepository` |

Importa con los alias (`@TenshiJS/...` en `src/`), nunca con rutas relativas que salgan del repositorio.

## 11. Reglas de la arquitectura

- Mantén las capas: **rutas → controller → builder → service → repositorio → adaptador**. Una ruta nunca consulta la base de datos; un controller nunca arma SQL.
- `tenshi/` nunca importa desde `src/`.
- Cada tabla nueva viene con una migración idempotente en la carpeta de su módulo. `Migrations.test` falla cuando las entidades y las migraciones difieren.
- Cada clave de configuración nueva tiene un valor de desarrollo en `tenshi-config.json`, un valor por defecto seguro en `normalizeConfig` y, si es un secreto, una regla en `StartupGuard.ts`.
- Varias escrituras que van juntas corren en una sola transacción (`withTransaction` o `.transactional()`). Publica los eventos después del commit. El trabajo que no se debe perder va a la cola durable, y su manejador debe ser seguro de ejecutar dos veces.
- Un módulo nuevo sale del generador y luego lo adaptas. Después de cambiar rutas, ejecuta `npm run contract`.
- El código de proveedores (IA, pagos, email, archivos, OAuth) va detrás de una interfaz y una fábrica; las pruebas usan la implementación falsa, nunca un servicio real.

## 12. Qué leer después

| Quieres... | Lee |
|---|---|
| Instalar y ejecutar | [Primeros pasos](GETTING-STARTED.md) |
| Seguir una petición | [Capas y una petición de principio a fin](core/request-lifecycle.md) |
| Agregar una función | [Módulos y el generador](core/modules-and-generator.md) |
| Conocer los patrones y por qué | [Patrones](PATTERNS.md), [SOLID](SOLID.md), los [ADRs](adr/README.md) |
| Estilo de código | [Convenciones](CONVENTIONS.md) |
| Configurar | [Configuración](CONFIGURATION.md) |
| Desplegar | [Despliegue](DEPLOYMENT.md) |
| Probar | [Pruebas](TESTING.md) |
| Actualizar desde 1.x | [Actualización](UPGRADING.md) |
| Estudiar en orden | [Ruta de aprendizaje](LEARNING-PATH.md), [Glosario](GLOSSARY.md), [Trabajar con Claude](WORKING-WITH-CLAUDE.md) |

Las guías de módulos, en orden de aprendizaje: [Autenticación y OAuth](modules/auth.md), [Autenticación en dos pasos](modules/two-factor.md), [Roles y permisos](modules/roles-and-permissions.md), [Transacciones y concurrencia](core/transactions-and-concurrency.md), [Multi-tenant](modules/multi-tenant.md), [Facturación](modules/billing.md), [Pagos](modules/payments.md), [Créditos de IA](modules/credits.md), [Caché](modules/cache.md), [Cola y jobs](modules/queue-and-jobs.md), [IA y agentes](modules/ai-and-agents.md), [Embeddings y RAG](modules/embeddings-and-rag.md), [Guardrails](modules/guardrails.md), [MCP](modules/mcp.md), [Prompts y evals](modules/prompts-and-evals.md), [Webhooks](modules/webhooks.md), [Archivos subidos](modules/uploads.md), [OpenAPI y el generador](modules/openapi-and-generator.md), [Auditoría y logs](modules/audit-and-logs.md), [Privacidad](modules/privacy.md), [Notificaciones y email](modules/notifications-and-email.md), [Plataforma](modules/platform.md).
