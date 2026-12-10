# Ruta de aprendizaje

> English: [docs/en/LEARNING-PATH.md](../en/LEARNING-PATH.md)

> Un camino desde lo básico hasta los temas avanzados. Sigue los pasos en orden: cada uno se apoya en el anterior. Cada paso tiene su guía (con un ejemplo, el razonamiento y preguntas de entrevista) y las pruebas que debes estudiar.

## Contenido
- [Cómo usar esta ruta](#cómo-usar-esta-ruta)
- [Los diez pasos](#los-diez-pasos)
- [Guías extra](#guías-extra)
- [Documentos de referencia](#documentos-de-referencia)

## Cómo usar esta ruta
1. Haz primero los [Primeros pasos](GETTING-STARTED.md), para tener una API en marcha.
2. En cada paso: lee la guía, ejecuta su ejemplo, abre las pruebas que aparecen en «Estudia las pruebas» y haz el ejercicio del final de la guía.
3. Cuando puedas responder sin mirar las preguntas de entrevista de una guía, pasa al siguiente paso.
4. ¿Una palabra que no conoces? Búscala en el [Glosario](GLOSSARY.md).

## Los diez pasos

| # | Tema | Guía | Pruebas que debes estudiar | Después podrás explicar |
|---|---|---|---|---|
| 1 | **Capas y una petición de punta a punta** | [Capas y una petición](core/request-lifecycle.md) | `test/e2e/AuthAndCrud.e2e.test.ts`, `test/unit/GenericController.test.ts` | qué hace cada capa y dónde nace un error de validación |
| 2 | **Módulos y el generador** | [Módulos y el generador](core/modules-and-generator.md) | `test/e2e/ModuleGenerator.e2e.test.ts`, `test/e2e/SpecGenerator.e2e.test.ts` | por qué un módulo es una sola declaración y por qué generamos en vez de copiar y pegar |
| 3 | **Autenticación, roles y permisos** | [Autenticación](modules/auth.md), [2FA](modules/two-factor.md), [Roles y permisos](modules/roles-and-permissions.md) | `test/e2e/RbacSessions.e2e.test.ts`, `test/e2e/TwoFactor.e2e.test.ts`, `test/e2e/OAuth.e2e.test.ts` | JWT y sesiones, un solo rol por usuario, anti-escalada de privilegios |
| 4 | **Transacciones y concurrencia** | [Transacciones y concurrencia](core/transactions-and-concurrency.md) | `test/integration/Transactions.test.ts`, `test/integration/TransactionScope.test.ts`, `test/e2e/Transactional.e2e.test.ts` | atomicidad, savepoints, reintento ante deadlock, bloqueos de fila |
| 5 | **Multi-tenant** | [Multi-tenant](modules/multi-tenant.md) | `test/e2e/Organizations.e2e.test.ts`, `test/integration/Tenancy.test.ts` | aislamiento entre organizaciones que falla cerrado |
| 6 | **Pagos y conciliación** | [Facturación](modules/billing.md), [Pagos](modules/payments.md) | `test/e2e/Payments.e2e.test.ts`, `test/e2e/BillingPlans.e2e.test.ts`, `test/e2e/BillingMulti.e2e.test.ts` | idempotency keys, el estado `unknown`, prorrateo, cupones |
| 7 | **Caché** | [Caché](modules/cache.md) | `test/e2e/Cache.e2e.test.ts`, `test/unit/Cache.test.ts`, `test/unit/HttpCache.test.ts` | etiquetas, single-flight, ETag, invalidación entre procesos |
| 8 | **Cola y agentes** | [Cola y trabajos](modules/queue-and-jobs.md), [IA y agentes](modules/ai-and-agents.md), [Créditos de IA](modules/credits.md) | `test/integration/JobQueue.test.ts`, `test/e2e/AgentRuns.e2e.test.ts`, `test/e2e/Credits.e2e.test.ts` | leases, reintentos, ejecuciones reanudables, el ledger de créditos |
| 9 | **RAG y embeddings** | [Embeddings, RAG y coincidencia semántica](modules/embeddings-and-rag.md) | `test/e2e/Rag.e2e.test.ts`, `test/e2e/Embeddings.e2e.test.ts` | vectores, búsqueda híbrida, RRF, citas |
| 10 | **Guardrails, MCP y evals** | [Guardrails](modules/guardrails.md), [MCP](modules/mcp.md), [Prompts y evals](modules/prompts-and-evals.md) | `test/unit/OwaspLlmTop10.test.ts`, `test/e2e/Mcp.e2e.test.ts`, `test/e2e/Prompts.e2e.test.ts`, `test/unit/Evals.test.ts` | defensas contra la inyección de prompts, aprobación humana, medir la calidad de la IA |

## Guías extra
Léelas cuando las necesites; siguen la misma plantilla.

| Guía | Cuándo |
|---|---|
| [Elige la forma de tu producto](PRODUCT-SHAPES.md) | antes de `npm run tenshi init`: un SaaS normal o un SaaS con empresas, y cómo cambiarlo después |
| [Webhooks](modules/webhooks.md) | envías eventos a otros sistemas |
| [Subidas de archivos](modules/uploads.md) | archivos grandes, subidas reanudables, importaciones de CSV |
| [OpenAPI, Postman y el cliente](modules/openapi-and-generator.md) | cambias rutas o publicas un contrato de API |
| [Auditoría y logs](modules/audit-and-logs.md) | necesitas un registro de quién hizo qué |
| [Privacidad](modules/privacy.md) | exportar y borrar datos de usuarios |
| [Notificaciones y correo](modules/notifications-and-email.md) | envías correos o avisos dentro de la aplicación |
| [Idiomas (i18n)](modules/i18n.md) | tus usuarios hablan más de un idioma, o uno solo que no es inglés |
| [Plataforma](modules/platform.md) | ajustes, «feature flags», UDC, comprobaciones de salud |

## Documentos de referencia
[Arquitectura](ARCHITECTURE.md) · [Patrones](PATTERNS.md) · [SOLID](SOLID.md) · [Convenciones](CONVENTIONS.md) · [Configuración](CONFIGURATION.md) · [Despliegue](DEPLOYMENT.md) · [Pruebas](TESTING.md) · [Actualización](UPGRADING.md) · [Trabajar con Claude](WORKING-WITH-CLAUDE.md) · [Glosario](GLOSSARY.md) · [Decisiones (ADR)](adr/README.md)

---
**Anterior:** [Trabajar con Claude](WORKING-WITH-CLAUDE.md) · **Siguiente:** [Capas y una petición](core/request-lifecycle.md) · **Índice:** [Índice de la documentación](README.md)
