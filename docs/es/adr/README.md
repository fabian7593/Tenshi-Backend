# Registros de decisiones de arquitectura (ADR)

> English: [docs/en/adr/README.md](../../en/adr/README.md)

Un ADR es una nota corta que registra **una decisión importante**: cuál era la situación, qué se decidió, qué más se consideró y cuánto cuesta. Explican *por qué* Tenshi es como es. Leerlos es la forma más rápida de prepararte para las preguntas de entrevista del tipo «¿por qué lo diseñaste así?».

Todos los ADR tienen el mismo formato: **Estado**, **Contexto**, **Decisión**, **Alternativas consideradas**, **Consecuencias**, **Guías y pruebas relacionadas**. Todos están **aceptados**. Una decisión que cambia más adelante recibe un ADR nuevo que reemplaza al anterior; los ADR viejos no se reescriben.

## Índice

| # | Decisión | Área |
|---|---|---|
| [0001](0001-framework-and-app-split.md) | `tenshi/` es el framework y `src/` es solo la aplicación | Estructura |
| [0002](0002-one-role-per-user.md) | Un solo rol por usuario | Seguridad |
| [0003](0003-same-schema-single-and-multi-tenant.md) | El mismo esquema en modo single y multi-tenant | Multi-tenant |
| [0004](0004-unknown-payment-state.md) | Un estado de pago `unknown` para respuestas ambiguas del proveedor | Pagos |
| [0005](0005-mandatory-idempotency-key.md) | La idempotency key es obligatoria para pagos y reembolsos | Pagos |
| [0006](0006-append-only-credit-ledger.md) | Un ledger de créditos en el que solo se agregan filas | Créditos de IA |
| [0007](0007-402-insufficient-credits.md) | HTTP 402 cuando no alcanzan los créditos | Créditos de IA |
| [0008](0008-modules-as-single-source-of-truth.md) | Los módulos (`defineModule` y `MODULES`) como única fuente de verdad | Estructura |
| [0009](0009-ambient-transactions-and-savepoints.md) | Transacciones ambientales con savepoints | Datos |
| [0010](0010-cache-store-abstraction.md) | Una abstracción de almacén de caché (memoria o Redis) | Rendimiento |
| [0011](0011-resumable-agent-runs.md) | Ejecuciones de agente que se reanudan por re-ejecución con puntos de control | IA |
| [0012](0012-exact-vector-search.md) | Búsqueda vectorial exacta sobre BLOBs, sin índice vectorial | IA |
| [0013](0013-prompt-registry-and-ab-testing.md) | Un registro de prompts con versiones y pruebas A/B | IA |
| [0014](0014-mcp-tools-are-declared-routes.md) | Las herramientas MCP son rutas declaradas, sin SDK | IA |
| [0015](0015-cross-process-invalidation-stamps.md) | Invalidación entre procesos con version stamps | Rendimiento |
| [0016](0016-native-cluster-pm2-optional.md) | Clúster nativo de Node; pm2 es opcional | Despliegue |
| [0017](0017-contract-generated-from-code.md) | El contrato de la API se genera a partir del código | Herramientas |
| [0018](0018-tenant-filter-fails-closed.md) | El filtro de tenant falla cerrado | Multi-tenant |
| [0019](0019-generator-first.md) | Primero el generador: los módulos nuevos se generan y luego se adaptan | Herramientas |
| [0020](0020-optional-dependencies.md) | Las dependencias pesadas o poco usadas son opcionales | Dependencias |
| [0021](0021-roles-per-company.md) | Roles por empresa: las plantillas se copian en la primera edición, con una escalera de niveles | Multi-tenant |
| [0022](0022-english-api-with-stable-codes.md) | La API habla inglés, con códigos estables que el cliente traduce | API |
| [0023](0023-oauth-providers-as-a-registry.md) | Proveedores de inicio de sesión como registro (Strategy + Registry) | Autenticación |
| [0024](0024-platform-console-and-support-access.md) | La consola de plataforma: suspender con un estado y visitas de soporte que no son membresías | Multi-tenant |
| [0025](0025-receipts-as-snapshots-and-trial-card-modes.md) | Recibos como fotos con un número sin huecos, y la prueba con la tarjeta al inicio o al final | Facturación |
| [0026](0026-card-on-file-and-the-two-ways-to-renew.md) | Tenshi cobra la tarjeta guardada con los proveedores sin suscripciones, y un plan recurrente se renueva solo o se paga a mano | Facturación |
| [0027](0027-pause-and-end-subscriptions-at-the-provider.md) | Una suscripción que renueva el proveedor se pausa, cambia de precio o se termina en el proveedor, y un fallo allá nunca bloquea a la empresa | Facturación |
| [0028](0028-one-next-charge-and-the-paid-next-period.md) | Una sola función dice cuánto cuesta el próximo periodo, y un periodo pagado por adelantado conserva su plan hasta el fin actual | Facturación |
| [0029](0029-company-branding-slug-and-contrast.md) | Marca de la empresa: el plan decide el nivel, el slug es estable y se retiene al abandonarlo, y el color debe pasar una prueba de contraste | Multi-tenant |
| [0030](0030-agency-access-is-resolved-not-copied.md) | Agencias: el acceso del equipo se resuelve al entrar y nunca se copia, y hay un solo nivel | Multi-tenant |
| [0031](0031-plan-fit-block-voluntary-downgrade-pause-on-cancel.md) | Ajuste al plan: bloquear una bajada voluntaria, pausar al cancelar o vencer | Facturación |
| [0032](0032-custom-domains-cname-txt-and-tls-outside.md) | Dominios propios: subdominio con CNAME, TXT como prueba de dueño, y TLS a pedido fuera de la aplicación | Multi-tenant |
| [0033](0033-money-that-came-in-is-never-lost.md) | El dinero que entró nunca se pierde, y nadie paga por lo que no tiene | Facturación, pagos |
| [0034](0034-one-sql-dialect-translated.md) | Un solo dialecto de SQL, traducido en la conexión para PostgreSQL y SQL Server | Datos |

## Cómo escribir un ADR nuevo

1. Copia el formato de uno existente y usa el siguiente número: `NNNN-short-name.md`.
2. Escríbelo con palabras sencillas. Una persona junior debería entender la situación sin leer el código.
3. Indica las alternativas que de verdad consideraste y el costo que aceptas.
4. Agrégalo a la tabla de arriba. Nunca edites la decisión de un ADR aceptado: escribe uno nuevo que lo reemplace.

Mira también: [Arquitectura](../ARCHITECTURE.md), [Patrones](../PATTERNS.md), [SOLID](../SOLID.md).
