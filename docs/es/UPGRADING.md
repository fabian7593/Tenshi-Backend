# Actualizar a Tenshi 2.0

> English: [docs/en/UPGRADING.md](../en/UPGRADING.md)

Esta guía es para un proyecto que corre Tenshi **1.x** (o una versión de desarrollo temprana de la 2.0) y pasa a la **2.0.0**.
Cada línea dice: qué era, qué lo reemplaza y qué haces tú.

## Contenido
- [0. Orden recomendado](#0-orden-recomendado)
- [1. Estructura del repositorio](#1-estructura-del-repositorio)
- [2. Configuración](#2-configuración)
- [3. Módulos, migraciones y datos](#3-módulos-migraciones-y-datos)
- [4. Roles y permisos](#4-roles-y-permisos)
- [5. Pagos, planes y créditos](#5-pagos-planes-y-créditos)
- [6. IA, agentes, RAG, prompts, MCP y embeddings](#6-ia-agentes-rag-prompts-mcp-y-embeddings)
- [7. Archivos, subidas y caché](#7-archivos-subidas-y-caché)
- [8. Seguridad, sesiones y auditoría](#8-seguridad-sesiones-y-auditoría)
- [9. Contrato de la API (OpenAPI, Postman, cliente)](#9-contrato-de-la-api-openapi-postman-cliente)
- [10. Generador, instalador y skills](#10-generador-instalador-y-skills)
- [11. Despliegue: pm2 y Docker](#11-despliegue-pm2-y-docker)
- [12. Cambios incompatibles en la API de TypeScript](#12-cambios-incompatibles-en-la-api-de-typescript)
- [13. Express 5, Node.js 22 y las herramientas](#13-express-5-nodejs-22-y-las-herramientas)
- [14. Proveedores al día con su documentación, y la prueba de carga](#14-proveedores-al-día-con-su-documentación-y-la-prueba-de-carga)
- [15. Una configuración por entorno, la configuración pequeña, el mapa y los archivos de la comunidad](#15-una-configuración-por-entorno-la-configuración-pequeña-el-mapa-y-los-archivos-de-la-comunidad)

## 0. Orden recomendado
1. Actualiza el código y ejecuta `npm install` (pm2 ya no es una dependencia: mira la sección 11).
2. Ejecuta `npm run migration:run` (o activa `DB.MIGRATIONS_RUN`). Las migraciones viejas nunca se tocaron; las nuevas son idempotentes y van por módulo.
3. Pasa de `roles.json` a la base de datos (sección 4) y de los flags `*.ENABLED` a `MODULES.*` (sección 2).
4. Lee la lista de cambios de código (sección 12) y compárala con tu propio código.
5. Ejecuta `npm run contract` si tu aplicación agrega rutas propias (sección 9).

## 1. Estructura del repositorio
- **Los módulos incluidos pasaron de `src/modules` a `tenshi/builtin`** (ai, audit, auth, billing, cache, config, credits, document, email, embeddings, health, jobs, log, mcp, notification, openapi, organization, payments, preferences, privacy, prompts, rag, role, semantic, udc, uploads, user, webhooks). Impórtalos como `@TenshiJS/builtin/<module>/...`.
  - Si modificaste un módulo incluido en la 1.x, mueve tus cambios a un módulo propio en `src/modules`, o extiéndelo desde ahí.
- Las entidades del framework (Document, Notification, Organization*, SemanticNote, UnitDynamicCentral, UserNotification) pasaron de `@entity/X` a `@TenshiJS/entity/X`. Sus migraciones pasaron de `src/migrations` a `tenshi/migrations` (mismos nombres de clase: las bases de datos ya instaladas no notan nada).
- Alias: `@index/index` pasa a ser `@TenshiJS/index`; `@index/app` pasa a ser `@TenshiJS/app/App`; `@index/entities` pasa a ser `@TenshiJS/app/Entities`; `@modules/index` pasa a ser `@TenshiJS/modules/index`; `@index/consts/Const` pasa a ser `@TenshiJS/consts/Const`; `@utils/FileUtils` pasa a ser `@TenshiJS/utils/FileUtils`. Los alias `@templates` y `@utils` se eliminaron.
- `package.json`: `main` es `build/tenshi/index.js`; los scripts `:prod` de los CLI usan `build/tenshi/cli/*.js`. `src/aliases.ts` pasó a `tenshi/aliases.ts` (`import '../tenshi/aliases'` en `src/server.ts`).
- `src/cli`, `src/seeds`, `src/consts`, `src/utils` y `src/templates` ya no existen. Los comandos de `npm run` son los mismos.
- Configuración: `URL_FILES.TEMPLATES_PATH` es `../templates`, `EMAIL_LANGUAGES_PATH` es `../data/json/emailMessages`, `REGEX_JSON` es `/tenshi/data/json/regex.json` (relativo a `tenshi/utils`). Si los personalizaste, mantenlos apuntando a tus propias carpetas.
- `src/data/json/messages.json` contiene solo los mensajes de la aplicación. Se suman a los mensajes del framework y ahora los **reemplazan** cuando coinciden.
- Los prompts `ai.*` pasaron de `src/prompts` a `tenshi/ai/prompts/seeds`; `src/prompts` es para los prompts de tu aplicación.
- `src/appModules.ts` tiene dos comentarios ancla (`// tenshi:generated-imports`, `// tenshi:generated-modules`): el generador agrega ahí los módulos. Sin ellos, te pide que agregues el módulo a mano.

## 2. Configuración
- **Los flags `*.ENABLED` de los módulos** (`AI`, `OAUTH`, `PAYMENTS`, `WEBHOOKS`, `QUEUE`, `VECTOR`) pasan a ser `MODULES.ai`, `.oauth`, etcétera. Al arrancar se avisa por cada uno que siga en el archivo; ya no se leen. Solo afecta a las versiones de desarrollo de la 2.0.
- `SERVER.MAX_REQUEST_PER_SECOND` pasa a ser `SERVER.RATE_LIMIT { ENABLED, MAX_REQUESTS, WINDOW_SECONDS }` (por defecto, sin la clave: 10 por segundo).
- `SUPER_ADMIN.ROLE_CODE` pasa a ser `SERVER.SUPER_ADMIN_ROLE`. `SERVER.CUSTOMER_REGULAR_ROLE` pasa a ser `ROLES.CLIENT_ROLE`. Borra `TEST.ROLE_TEST`.
- `EMAIL.SERVICE` pasa a ser `EMAIL.HOST`, `PORT`, `SECURE` (sin `HOST`, el correo va al transporte `log`).
- Claves eliminadas sobre las que avisa el arranque: `AI.RAG.HYBRID` (RAG es híbrido cuando el módulo `embeddings` está activo; nueva `AI.RAG.RRF_K`), `AI.CHAT.SYSTEM_PROMPT` (ahora es el prompt `ai.chat`), `PLANS.CATALOG` y `PLANS.DEFAULT_PLAN` (ahora están en la base de datos).
- Claves nuevas, todas con valores por defecto: `TENANCY`, `CREDITS`, `CACHE.*`, `UDC.CACHE_SECONDS`, `UPLOADS.*`, `OPENAPI`, `EMBEDDINGS`, `MATCHER.PROFILES`, `AI.CREDITS.PAUSE_AT_PERCENT`, `AI.AGENTS.*`, `AI.LIMITS.*`, `AI.RAG.REQUIRE_CITATIONS`, `AI.PROMPTS`, `AI.EVALS`, `AI.GUARDRAILS`, `MCP`, `PLANS.*`, y las entradas de `MODULES` `credits`, `cache`, `uploads`, `openapi`, `embeddings`, `rag`, `prompts`, `mcp`, `organizations`. Mira [CONFIGURATION](CONFIGURATION.md).
- Variables de entorno nuevas: `TENSHI_REDIS_URL`, `TENSHI_UPLOADS_SIGNING_SECRET`, `TENSHI_MCP_ENCRYPTION_KEY`, `TENSHI_INSTANCES`, `TENSHI_CLUSTER_MODE`, `TENSHI_CLUSTER_PID_FILE`. `ConfigManager` lee un `.env` junto al archivo de configuración (nunca reemplaza el entorno real, y no se lee cuando `NODE_ENV=test`).
- `AUDIT.ENABLED=false` ya no apaga los eventos de seguridad ni las acciones auditadas declaradas.
- Modo multi-tenant (varias organizaciones): `TENANCY.MODE = "multi"` después de `npm run tenancy:to-multi` (sección 3).

## 3. Módulos, migraciones y datos
- **Instalado no es lo mismo que activado.** Un módulo instalado pero desactivado sigue cargado (entidades, migraciones y rutas detrás de una compuerta). "Instalado" lo deciden las migraciones registradas, no la fila de `tenshi_modules`.
- Las migraciones van por módulo (`tenshi/migrations/<module>`, `src/migrations/<module>`) y se cargan solo si el módulo está activo o instalado.
- `npm run module:purge <module>` borra las tablas de un módulo desactivado (con una copia de seguridad `.sql` y una confirmación escrita). Se niega si el módulo es del núcleo, si está activo, si otro módulo depende de él o si una llave foránea externa apunta a él.
- Módulos nuevos: `organizations` (activo; las rutas responden 404 en modo single), `credits` (apagado), `cache`, `uploads` (activo), `openapi` (activo), `embeddings` (apagado), `rag`, `prompts`, `mcp` (apagado). Todas las migraciones nuevas son idempotentes.
- `BillingOwners` **renombra** `subscriptions.current_for_user` a `current_owner` y `usage_counters.user_id` a `owner_id`. El SQL propio que lea esas columnas debe usar los nombres nuevos.
- Multi-tenant: `npm run tenancy:to-multi` llena `tenant_id` en las tablas con tenant (incluidas `ai_runs` y `ai_conversations`). Las conversaciones viejas de una aplicación que ya era multi tienen `tenant_id` NULL: asígnales una organización con un `UPDATE` si quieres verlas.
- Opciones nuevas de `defineModule`: `tenantEntities`, `activeWhen`, `seed(dataSource, config)`, `mcpTools`, `mcpPrompts`; `grantTo` acepta `"owner"`.
- `GET /privacy/export` tiene secciones nuevas `organizations` y `credits`; borrar una cuenta anonimiza la billetera.
- La tabla `ai_chunks` (el RAG viejo) se queda con sus datos y nadie la lee. Vuelve a ingerir con `POST /rag/documents` y bórrala a mano si quieres.

## 4. Roles y permisos
- **`roles.json` ya no se lee** (ni `URL_FILES.ROLES_JSON` ni `ROLES.SOURCE`). Para actualizar: ejecuta `npm run migration:run`; antes del primer arranque pon en `ROLES.CLIENT_ROLE` el código de tu rol público de la 1.x (si no, se crea un rol nuevo `client`); luego ejecuta **una vez** `npm run roles:import -- ./path/to/roles.json` (te pide escribir `import roles`, solo agrega, y se puede repetir). Por último, borra el archivo y la clave. Lo que antes agregabas al archivo ahora se declara en `defineModule({ permissions: [...] })`; los roles se editan por medio de `/roles`.
- El primer arranque siembra los roles del sistema con sus permisos. El super admin ya no necesita que los módulos estén listados en un archivo.
- **Dar un rol exige tener todos sus permisos** (con el mismo alcance o uno mayor) en `PUT /users/:id/role`, `/user/edit` y `/user/add`, para todos los actores menos el super admin (antes bastaba el nivel). `admin` incluye a `client` y `owner` incluye a `client`: en cada arranque se les agregan los permisos de `client` que les falten, y no puedes quitarles un permiso de `client` (403 `ROLES_KEEP_CLIENT_PERMISSIONS`).
- `roles.is_org_assignable` (activo en `client` y `owner`): `POST/PUT /roles` lo aceptan solo del super admin.
- `/user/edit` sobre tu propia cuenta ya no cambia el rol ni el estado (ni siquiera para el super admin). Un admin (nivel 80) puede editar usuarios de nivel menor. Registrarse sin `role_code` recibe el rol `is_default` (antes: 400), y un rol en el cuerpo ya no se fuerza.
- Permisos sembrados nuevos: `organization.*`, `organization.billing`, `ui.organizations`, `plan.*`, `plan_price.*`, `coupon.*`, `credit_pack.*`, `ai_credit_rate.*`, `credits.read`, `credits.adjust`, `cache.read`, `cache.clear`, `upload.*`, `openapi.read`, `ai.update`, `rag.*`, `embeddings.read`, `embeddings.reindex`, `ai_prompt.*`, `prompts.publish`, `mcp.connect`, `mcp.use_tools`, `mcp.manage`. Las pantallas de ejemplo y el rol de ejemplo "Analyst" ya no se siembran.
- El mensaje `UNKNOWN_ROLE` cambió; `screens_access` en la respuesta del login es `[]` en lugar de null.
- En modo multi, `res.locals.jwtData.role` es el rol efectivo en la organización y `platform_role` el de la plataforma; `GET /me/permissions` muestra el rol de la organización activa.

## 5. Pagos, planes y créditos
- **`Idempotency-Key` es obligatoria** al crear pagos y reembolsos (400 si falta); ya no se genera una al azar. Mira [Pagos](modules/payments.md).
- Los pagos y los reembolsos tienen el estado `unknown` ("por conciliar"): un timeout del proveedor responde 200 con `status: "unknown"` (antes: 502). Ruta nueva `POST /payments/:id/refunds/:refundId/resolve`.
- `IPaymentProvider` tiene dos métodos obligatorios nuevos: `findPayment(lookup)` y `findRefund(lookup)`. `PaymentError("provider_unavailable")` es nuevo (502).
- **Los planes pasaron a la base de datos.** `PLANS.CATALOG` y `PLANS.DEFAULT_PLAN` se importan una sola vez en el primer arranque (o con `migration:run` / `setup`) y después se ignoran. Administra los planes con `/plan`, `/plan_price` y `/coupon`. Sin catálogo y con la tabla vacía, se siembran Free y Pro. Una prueba gratis es una por cuenta (u organización).
- Código: `tenshi/billing/Plans.ts` es asíncrono (`await getPlan(code)` devuelve un `CatalogPlan`); `planProblems`, `problemsOfPlan` y `PlanConfig` se eliminaron. `addInterval(date, interval, count, timeZone)`. Nuevo `FeatureFlags.setPlanFeaturesSource`.
- Rutas nuevas: `POST /me/subscription/change`, `POST /me/coupons/redeem`, `GET /me/coupons`. `POST /me/subscription` acepta `price_id` y `coupon_code`. `GET /plans` agrega `prices`, `credits` e `id`. En modo multi, se necesita `organization.billing` para pagar, cambiar, cancelar y canjear.
- **Créditos** (`MODULES.credits = true`, luego `migration:run`): con el módulo activo, toda llamada de IA con un usuario o una organización necesita créditos (sin saldo: 402, `AIError` `insufficient_credits`). Da créditos con un plan que tenga `credits.ai`, un paquete o un ajuste. Nuevo propósito de pago `credit_pack` (`registerPaymentPurpose`). `IAIUsageRecorder.record` puede devolver el id; `RequestHandlerBuilder.requireCredits(n)`. Mira [Créditos](modules/credits.md).
- `PermissionService.invalidate()` y `PlanCatalog.invalidate()` devuelven `Promise<void>`.

## 6. IA, agentes, RAG, prompts, MCP y embeddings
- **`POST /ai/agents/run` se eliminó.** Usa `POST /ai/runs { agent: "draft-verify-refine", input: {...} }`. Responde con la ejecución encolada; síguela con `GET /ai/runs/:id/events` o `GET /ai/runs/:id` (su respuesta cambió). Una ejecución que su revisión no aprueba ahora se pausa con el motivo "limit" (antes terminaba "rejected"; usa `onLimit: "stop"` para el comportamiento anterior). Permiso nuevo `ai.update`.
- **`tenshi/ai/agents/RunTrace.ts` se borró** (`IRunTraceRecorder` y compañía): usa `IRunStore` / `MemoryRunStore`. `Orchestrator` ya no tiene `finish()`, `fail()` ni `trace()` (usa `steps()` y `totals()`); `OrchestratorOptions.recorder` ahora es `store`; registra las ejecuciones de tu aplicación con `registerAgentRun(...)`. Una herramienta con `AITool.permission` en un agente de ejecución ahora corre si el usuario tiene el permiso (`OrchestratorOptions.can`).
- **`POST /ai/rag/ingest` y `/ai/rag/ask` se eliminaron.** Usa el módulo `rag` (`MODULES.rag = true`; necesita `queue`, y `/rag/ask` necesita `MODULES.ai`): `POST /rag/documents`, `POST /rag/ask`, `POST /rag/search`. El permiso pasa de `ai.create` a `rag.*`. Se eliminaron: `VectorRagStore`, `MemoryRagStore`, `IRagStore`, `RagChunkInput`, `keywordScore`, `AiChunk` e `indexExtractedText()` (usa `POST /rag/documents { extraction_id }`). `RagService` cambió por completo (`ragService()`).
- El módulo `vector` ya no depende de `ai` y no tiene entidades; `MODULES.vector` sigue siendo el interruptor para el soporte de vectores de MariaDB 11.7+.
- Prompts: `AI.CHAT.SYSTEM_PROMPT` pasa a ser el prompt `ai.chat` (`src/prompts/ai.chat.md` o `POST /prompts/ai.chat/versions`); `GROUNDED_SYSTEM_PROMPT` / `buildGroundedPrompt()` pasan a ser el prompt `rag.answer` y `groundedQuestion()`; `TASK_SCHEMA` / `TASK_EXTRACTOR_ROLE` pasan a ser el prompt `ai.task_extractor`. `AgentDefinition.role` es opcional (o `prompt: { key, values }`). Módulo `prompts` (`MODULES.prompts`; una instalación existente lo activa y ejecuta `migration:run`).
- **El modelo ahora recibe los resultados de las herramientas encerrados** (`<untrusted_data source="tool:...">`, con `& < >` escapados). Revisa un prompt tuyo que dependa del formato crudo. Una respuesta de RAG sin cita pasa a ser "I could not confirm that in the documents." (`AI.RAG.REQUIRE_CITATIONS: false` restaura el comportamiento anterior). Guardrails (barreras de seguridad): `AIErrorCode` `guardrail` (422). Mira [Guardrails](modules/guardrails.md).
- MCP: módulo `mcp` (`MODULES.mcp = true`, luego `migration:run`); define `TENSHI_MCP_ENCRYPTION_KEY` para los servidores con credenciales; la ruta pública `/mcp` se agrega sola a `REQUEST_WITHOUT_JWT/_API_KEY`; `npm run mcp:stdio`. Mira [MCP](modules/mcp.md).
- Embeddings locales: `npm run embeddings:download` (dependencias opcionales `onnxruntime-node`, `@huggingface/tokenizers`; la carpeta `models/` está en `.gitignore`). **El modelo recomendado se descarga de un commit fijo de Hugging Face y se comprueba el SHA-256 de cada archivo** (un archivo que no coincide se borra y el comando falla). Un modelo propio se descarga sin comprobar, y el comando lo avisa.
- **Si, después de una caída brusca de MariaDB, la búsqueda por palabras clave de RAG no encuentra nada**, ejecuta `npm run tenshi rag rebuild-fulltext`. Reconstruye el índice FULLTEXT de `rag_chunks` sin perder filas.

## 7. Archivos, subidas y caché
- `IFileStorage` tiene dos métodos nuevos, `stat(key)` y `read(key, range?)`; un almacenamiento propio debe implementarlos. `LocalDiskStorage` reintenta el renombrado cuando Windows retiene el archivo un momento.
- `MODULES.uploads` (activo; depende de `document` y `queue`); `UPLOADS.*`; límite por plan `uploads.max_file_mb`. Tablas nuevas `uploads`, `data_imports`, `text_extractions`. Ruta pública nueva `/document/signed/:token`. CORS permite `Range` y los encabezados de tus, y expone `Content-Range`, `Upload-Offset` y otros. Con S3, las partes deben ser de al menos 5 MB. Dependencias opcionales `@tus/*`, `unpdf`, `mammoth`.
- Caché: módulo `cache` (permisos `cache.read` / `cache.clear`), `CACHE.*`, dependencia opcional `ioredis` (`TENSHI_REDIS_URL`). **El ETag implícito de Express está apagado**: usa `CACHE.HTTP.RULES` o `httpCache()`. `StampName` acepta `cache:*`; `UdcController` usa `UdcRepository`.

## 8. Seguridad, sesiones y auditoría
- Migraciones `RolesAndPermissions` y `UserSessions` (roles, permisos, `tenshi_cache_versions`, `user_sessions`, `audit_logs.is_security`, índice `users.role_code`). Con `JWT.REVOCATION_STORE = "database"`, cada petición autenticada lee la marca de versión (una consulta por llave primaria).
- `entity.*` ya no es una acción declarada del módulo de auditoría (sigue dependiendo de `AUDIT.ENABLED`).
- `StartMiddleware` y `RateLimitMiddleware` aceptan peticiones dentro del mismo proceso; `SsrfGuard.refusedAddresses/guardedLookup` aceptan `SsrfSettings`.

## 9. Contrato de la API (OpenAPI, Postman, cliente)
- **`Tenshi.postman_collection.json` ahora es un archivo generado** (no lo edites). Las peticiones especiales y los scripts van en `automation/postman-scenarios.json`; luego ejecuta `npm run postman`. Los nombres de las peticiones son `METHOD /path`.
- `generatePostmanCollection` se eliminó de `automation/AutomationTest.ts` y también su salida `test/generated/postman/` (`test/generated/` se quitó de `.gitignore` y de `tsconfig.json`).
- Archivos generados que se versionan: `openapi.json`, `Tenshi.postman_environment.json`, `client/tenshi-client.ts`. Regéneralos con `npm run contract` cada vez que agregues o cambies una ruta (una prueba falla si están desactualizados). `npm run contract -- --check` lo verifica.
- `MODULES.openapi` y `OPENAPI` (con `FILE`): en producción el despliegue debe incluir `openapi.json` (el Dockerfile lo hace). Las rutas `/openapi.json`, `/docs` y `/docs/*` son públicas, y en producción responden 404 salvo que `OPENAPI.PRODUCTION = "protected"`. Dependencias: `swagger-ui-dist` (opcional), `@seriousme/openapi-schema-validator` (desarrollo).
- En cada ruta, construye el `RequestHandlerBuilder` **antes** de hacer cualquier trabajo. Las rutas de protocolo que no lo usan se marcan con `noProbe()` (`/health`, `/ready` y `/document/signed/:token` ya lo están). `GenericRoutes.describe()` documenta lo que el builder no declara. Mientras se genera el contrato, el envío de webhooks se bloquea igual que la base de datos y la red de los proveedores. Mira [OpenAPI](modules/openapi-and-generator.md).

## 10. Generador, instalador y skills
- `automation/Tenshi.ts` ya no exporta `parseCommand`, `generateModule` ni `USAGE`: pasaron a `automation/GenerateCommand.ts`.
- Los controladores que crea `generate module` extienden `ActionController` y tienen `answerError`; el servicio generado exporta `<Name>RuleError` y el controlador su tabla de estados (`answerRules`). El código ya generado sigue funcionando.
- `npm run tenshi` es la única entrada (`init`, `generate` con `--dry-run` / `--no-tests` / `--spec`, `module`, `migrate`, `contract`, `roles:import`, `tenancy`, `embeddings:download`, `rag rebuild-fulltext`). Archivos nuevos: `.claude/skills/*`, `AGENTS.md`, `automation/specs/*`, `src/modules/<module>/module.spec.json`. Líneas nuevas de `.gitignore`: `tenshi-config.json.bak-*`, `.tenshi-cluster.pid`.
- Calidad: `npm run lint` (ESLint: variables e imports sin usar, `prefer-const`, `no-var`, imports solo por alias, `tenshi/` nunca importa desde `src/`) corre en CI. Dependencias de desarrollo nuevas: `eslint` y `typescript-eslint`. Mira [CONVENTIONS](CONVENTIONS.md).

## 11. Despliegue: pm2 y Docker
- **pm2 ya no es una dependencia** (es AGPL-3.0). Instálalo de forma global (`npm i -g pm2`) o usa el clúster nativo de Node. `npm run start:cluster` usa pm2 si está en el PATH, y el clúster nativo en caso contrario (N procesos según `TENSHI_INSTANCES`, `NODE_APP_INSTANCE` de 0 a N-1, reinicio de un «worker» que se cae, parada ordenada, recarga uno por uno con SIGUSR2 en Linux/macOS). `TENSHI_CLUSTER_MODE=native` fuerza el nativo. El modo nativo corre en primer plano (no es un demonio). Sin pm2, `npm run cluster:status`, `stop` y `reload` lo dicen con claridad. Mira [DEPLOYMENT](DEPLOYMENT.md).
- **Dockerfile:** `ARG WITH_PM2=true` instala pm2 de forma global; `--build-arg WITH_PM2=false` construye la imagen sin él. El comando de la imagen ahora es `node scripts/cluster.js runtime` (pm2-runtime si existe, clúster nativo si no): **el valor por defecto cambia a 2 procesos** (`TENSHI_INSTANCES=1` para uno solo). Copia `scripts/` y `ecosystem.config.js`.
- Un despliegue con PM2 o a mano debe copiar `openapi.json` junto a la aplicación.

## 12. Cambios incompatibles en la API de TypeScript
- Errores de reglas: **un solo helper** (`tenshi/errors/answerRuleError.ts`) y una sola clase base (`RuleError`). Se eliminaron: `answerAIError`, `answerCreditError`, `answerMcpError`, `answerOrganizationError`, `answerBillingError`, `answerRoleRuleError` y `answerBillingRuleError`. Cada módulo ahora exporta su tabla `<MODULE>_RULES`, y el controlador llama a `this.answerRules(reqHandler, error, TABLE)` (`ActionController`) o a `answerRuleErrorOrGeneral(...)`. Las clases de error de reglas (`RoleRuleError`, `CreditError`, `PaymentError`, `AIError`, `McpError`...) mantienen el mismo `code` y ahora extienden `RuleError`. Los estados HTTP y los textos no cambiaron. Un controlador propio que importaba un `answer<X>Error` debe pasar a la tabla.
- Nombre reservado nuevo en los controladores de acciones: `answerRules`.
- Código muerto eliminado: `ConstEnums` (las constantes `DOC_TYPE_*` de `Const.ts`), `formatNormalDate` y `format12Hour` (`tenshi/utils/formatDateUtils.ts`), `generateRandomCode` (`tenshi/utils/generalUtils.ts`), `AUDIT_MODULE` (`AuditRoutes`). Claves sin uso de `messages.json`: `DONT_DELETE`, `ERROR_BODY_JSON`, `VALID_TOKEN_SUCCESS`, `INVALID_REFRESH_TOKEN`, `PREFERENCE_INVALID`, `PAYMENT_PROVIDER_DISABLED`, `PAYMENT_FLOW_NOT_SUPPORTED`, `PAYMENT_INVALID_REQUEST`, `PAYMENT_INVALID_TRANSITION`, `PAYMENT_REFUND_NOT_SUPPORTED`, `PAYMENT_INVALID_AMOUNT`, `PAYMENT_PROOF_INVALID`, `PAYMENT_NOT_MANUAL`, `AI_NOT_FOUND`. Un proyecto que use alguna la define en su propio `src/data/json/messages.json`.
- `GeneralTransporter` pasa a ser `SmtpTransporter`; `RoleRepository` ya no existe (usa `getPermissionService()`).
- Los eventos del bus de eventos, `AIToolContext`, `AgentOutput`, `ToolLoopResult`, `IAICreditMeter`, `HttpAction.dynamicErrorMessageDirectly(status, message, data?)`, `AIClientOptions.maxOutputTokens`, `useCreditMeter` y los tipos de `tenshi/ai` ganaron campos opcionales; ninguno quita un campo.
- `LogController.getAllLogs` pasó a `LogRepository.findByFilters`; el `UPDATE` de `sessions_valid_after` pasó de `UserController` a `UserRepository.markSessionsValidAfter`.
- Las reglas de los controllers de auth, oauth, document, email y user pasaron a servicios: `AuthService`, `OAuthLoginService.login` / `unlink`, `DocumentService`, `UserEmailService` y `UserService`, con las tablas `AUTH_RULES`, `OAUTH_PROVIDER_RULES`, `OAUTH_ACCOUNT_RULES`, `DOCUMENT_RULES`, `EMAIL_RULES` y `USER_RULES`. `OAuthError` ahora extiende `RuleError`. `OAuthLoginService.unlink(user, provider, context)` pasó a `unlink(userId, provider, context)` y lanza `OAuthAccountError` en vez de responder `"not_linked"` / `"last_login_method"` (se quitó el tipo `UnlinkResult`). Las rutas, los estados y los textos no cambiaron.

## 13. Express 5, Node.js 22 y las herramientas
- **Node.js 22.13 o más nuevo** (`engines` en `package.json`); el CI corre en Node 22, 24 y 26.
- **Express 5** (`express` ^5.3, `body-parser` ^2, `@types/express` ^5). Las rutas y las respuestas de Tenshi no cambiaron. En las rutas de tu propia app:
  - un comodín necesita nombre: `*` pasa a `/*path` o `{/*path}`; `:id?` pasa a `{/:id}`; una ruta no lleva expresiones regulares ni `( ) [ ] + ?` (ver [CONVENCIONES](CONVENTIONS.md#3-rutas));
  - `req.query` es un getter: no se le asigna nada. El lector de la query es el simple (`?a[b]=1` es la clave `a[b]`, no un objeto); una app que necesite objetos anidados pone `app.set("query parser", "extended")`;
  - los valores de `req.params` tienen el tipo `string | string[]` (un comodín con nombre da una lista): léelos con `String(req.params.id)`;
  - ya no existen `res.send(status)`, `res.json(body, status)`, `res.redirect(url, status)`, `app.del`, `req.param()` ni `res.sendfile`: usa `res.status(code).send()`, `res.redirect(status, url)`, `app.delete`, `req.params` / `req.query` y `res.sendFile`;
  - una promesa rechazada de un manejador `async` ahora llega al manejador de errores (antes era un rechazo sin atender);
  - sin cuerpo, `req.body` queda `undefined` en Express 5; la app de Tenshi lo deja en `{}` después de `express.json`, como en la 1.x. Una app que arma su propia app de Express hace lo mismo;
  - el código que recorría `app._router.stack` usa `app.router.stack`: ya no hay `layer.regexp` (usa `layer.match(path)`) y `route._handles_method` es `route._handlesMethod`. `InProcessRequest` ya no pone `request._body` (body-parser 2 no lo lee).
- **TypeScript 6** (`tsconfig.json`): `"types": ["node", "jest"]` (TypeScript 6 no incluye ningún paquete `@types` por defecto), sin `baseUrl` (los `paths` empiezan con `./`) y `"moduleResolution": "node10"` con `"ignoreDeprecations": "6.0"` hasta TypeScript 7. Un proyecto con su propio `tsconfig.json` hace lo mismo.
- **Jest 30** (`@types/jest` 30): los alias de matchers que quitó (`toBeCalled`, `toBeCalledWith`, `toReturn`, `toThrowError`...) pasan a `toHaveBeenCalled`, `toHaveBeenCalledWith`, `toHaveReturned` y `toThrow`.

## 14. Proveedores al día con su documentación, y la prueba de carga

- **Stripe:** cada llamada manda `Stripe-Version` (por defecto `2026-11-18.endive`, clave `PAYMENTS.PROVIDERS.STRIPE.API_VERSION`). **Qué hacer:** pon la misma versión en tu endpoint de webhooks del panel de Stripe. El flujo directo manda `allowed_payment_method_types[0]=card` en lugar de `payment_method_types[0]=card` (Stripe quitó el campo viejo desde `2026-09-30.endive`); una versión fijada anterior conserva el campo viejo.
- **PayPal:** la verificación del webhook devuelve `webhook_event` byte por byte, como exige PayPal. Nada que hacer.
- **Anthropic:** la temperatura ya no se manda a Claude 4.7 en adelante ni a los modelos 5.x (responden `400`). `usage.inputTokens` ahora incluye las lecturas y escrituras del caché (antes solo `input_tokens`), y `cachedInputTokens` reporta las lecturas. El adaptador ahora hace streaming. **Qué hacer:** nada; los créditos de una llamada con caché ahora se calculan sobre toda la entrada.
- **OpenAI:** `api.openai.com` recibe `max_completion_tokens` en lugar de `max_tokens`; los demás servidores compatibles conservan `max_tokens`.
- **Gemini:** los tokens de salida incluyen los de razonamiento, los resúmenes del razonamiento quedan fuera de la respuesta, se reporta el prompt en caché y el adaptador hace streaming.
- **S3:** con `FILE_STORAGE.AWS.ENDPOINT` el cliente pone `requestChecksumCalculation` y `responseChecksumValidation` en `WHEN_REQUIRED` (los servicios compatibles con S3 no aceptan los checksums por defecto del SDK).
- **`npm run load`** (nuevo, con la dependencia de desarrollo `autocannon`) mide `/health`, el login y un listado. No forma parte de la suite.
- **CI:** `.github/workflows/ci.yml` tiene un usuario de base de datos con contraseña generada, la comprobación del contrato y un trabajo `docker` (imagen, `/health`, `/ready`, newman). Nada que hacer en tu proyecto.
- **Ayudas de prueba:** una prueba que revoca tokens (logout, cambio de contraseña) los borra con `DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?` (la tabla no tiene `created_date`).

## 15. Una configuración por entorno, la configuración pequeña, el mapa y los archivos de la comunidad

- **`tenshi-config.prod.json` ya no lo ignora git.** Los archivos de los entornos (`tenshi-config.<entorno>.json`) se suben a git y **no llevan secretos**; solo se ignora `tenshi-config.local.json`. **Qué hacer:** si tu `tenshi-config.prod.json` tiene secretos reales (una costumbre de 1.x), pásalos a `.env` o a variables `TENSHI_*` (lo recomendado) o agrega `tenshi-config.prod.json` a tu `.gitignore` **antes** de subirlo o de construir una imagen con él (las dos formas funcionan; mira [Dónde van los secretos](CONFIGURATION.md#dónde-van-los-secretos)), y ejecuta `npm run tenshi config check -- --env=prod`: avisa de cada secreto escrito en un archivo que se sube, por nombre, nunca por valor. `.dockerignore` deja fuera de la imagen todo `tenshi-config.*.json`: monta el archivo al ejecutar, como antes.
- **`TENSHI_ENV`** (nuevo) elige `tenshi-config.<entorno>.json`. Sin él nada cambia. El orden ahora es: ruta explícita, `TENSHI_CONFIG`, `TENSHI_ENV`, `NODE_ENV=production` (`tenshi-config.prod.json`), `tenshi-config.json`.
- **`npm run tenshi config check`** (nuevo; `npm run config:check:prod` desde la compilación) para tu pipeline: sale con error cuando la configuración no arrancaría, e imprime nombres, nunca valores. `deploy-prod.sh` y el trabajo Docker del CI lo ejecutan.
- **Archivos de configuración pequeños:** `COMPANY`, `SERVER`, `SUPER_ADMIN`, `DB`, `JWT` (las duraciones), `URL_FILES`, `LOG` y las rutas públicas de `HTTP_REQUEST` ahora tienen valores por defecto como cualquier otra sección. Nada que hacer: un archivo que los tenga se lee como antes. El instalador escribe solo el núcleo y los módulos que elegiste (`MODULES` lista lo que está prendido, y un `false` para un módulo que viene prendido por defecto y no se eligió).
- **El instalador** pregunta primero un atajo (`--preset=basic|saas|saas-ai|custom`) y qué entornos escribir (`--environments=local,prod`). Con `--yes` y sin `--preset` se porta como antes (`custom`, los módulos que listes). Ejecutarlo otra vez con `--force` en un proyecto que tiene una configuración completa **poda las secciones de los módulos apagados** (el archivo viejo queda como `tenshi-config.json.bak-<hora>`).
- **`npm run test:modules`** (nuevo): las pruebas del núcleo y de los módulos prendidos. **`npm run tenshi map`** (nuevo): `.tenshi/map.md` y `.tenshi/map.json`; súbelos a git, y vuelve a ejecutar el comando cuando agregues o cambies un módulo, una ruta, una tabla o una prueba (una prueba falla cuando el mapa está viejo).
- **Movido:** la tabla «módulo a sus pruebas» de `Conventions.test.ts` ahora es `automation/ModuleTests.ts` (la prueba la importa). No se borró nada.
- **Contribuir:** los commits llevan una línea `Signed-off-by` (`git commit -s`, el DCO; no hay CLA), el CI lo revisa en los pull requests, y hay un `CODE_OF_CONDUCT.md`. `SECURITY.md` recibe reportes solo por los reportes privados de GitHub, con metas de 30, 60 y 120 días.

---
**Anterior:** [Ruta de aprendizaje](LEARNING-PATH.md) · **Siguiente:** [Trabajar con Claude](WORKING-WITH-CLAUDE.md) · **Índice:** [Índice de la documentación](README.md)
