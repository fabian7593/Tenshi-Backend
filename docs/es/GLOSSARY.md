# Glosario

> English: [docs/en/GLOSSARY.md](../en/GLOSSARY.md)

> Las palabras que se usan en todas las guías, una línea cada una. Los enlaces apuntan a la guía donde puedes ver el término en acción. Los títulos conservan el término en inglés, tal como aparece en el código y en las guías; la traducción va en la definición.

## Contenido
[Las palabras del producto](#las-palabras-del-producto)

[A](#a) · [B](#b) · [C](#c) · [D](#d) · [E](#e) · [F](#f) · [G](#g) · [I](#i) · [J](#j) · [L](#l) · [M](#m) · [O](#o) · [P](#p) · [R](#r) · [S](#s) · [T](#t) · [U](#u)

## Las palabras del producto

Las palabras que ves en las pantallas y en todas las guías. El resto de la página tiene las palabras del código.

- **Super admin.** Tú: quien maneja el SaaS y cobra.
- **Empresa** (en el código, *organization*). Tu cliente: tiene un plan, datos y un equipo.
- **Dueño.** La persona que creó la empresa, o que la recibió del dueño anterior. Elige el plan.
- **Espacio de cliente.** El espacio que una agencia le da a cada uno de sus clientes.
- **Forma.** Quién entra y quién paga: `personal`, `team`, `team-solo` o `agency` ([Formas de producto](PRODUCT-SHAPES.md)).
- **Plan, límite, función.** Lo que vendes, cuánto permite y qué abre.
- **Preset.** Un atajo del instalador que prende varios módulos a la vez.
- **Skill, plugin.** Las instrucciones que sigue Claude Code para una tarea, y el paquete que las trae ([Las skills](SKILLS.md)).
- **Contrato.** La lista de lo que ofrece el backend (`openapi.json`). La web se genera a partir de ella.
- **Webhook.** Un mensaje que tu SaaS le manda a otro sistema cuando pasa algo.

## A

### Adapter
Adaptador: una clase pequeña que esconde a un proveedor detrás de nuestra propia interfaz (por ejemplo, Stripe detrás de `IPaymentProvider`), para poder cambiar de proveedor sin tocar el resto. Mira [Patrones](PATTERNS.md).

### Agent run
Ejecución de agente: un trabajo de IA de varios pasos que guarda un punto de control («checkpoint») después de cada paso, para poder pausarse, reanudarse o detenerse sin perder trabajo. Mira [IA y agentes](modules/ai-and-agents.md).

### Allow-list
Lista de permitidos: una lista de lo que se permite (todo lo demás se rechaza). Los servidores MCP externos deben estar en ella. Mira [MCP](modules/mcp.md).

### Anti-escalation
Anti-escalada de privilegios: la regla de que nadie puede dar un rol con más poder del que él mismo tiene. Mira [Roles y permisos](modules/roles-and-permissions.md).

### Audit trail
Registro de auditoría: una tabla de quién hizo qué y cuándo, escrita en la misma transacción que el cambio. Mira [Auditoría y logs](modules/audit-and-logs.md).

## B

### Builder
Un patrón que construye un objeto complejo paso a paso. `RequestHandlerBuilder` construye el comportamiento de una ruta. Mira [Capas y una petición](core/request-lifecycle.md).

## C

### Checkpoint
Punto de control: el resultado guardado de un paso de una ejecución de agente. Al reanudar, los pasos terminados no se repiten. Mira [IA y agentes](modules/ai-and-agents.md).

### Circuit breaker
Cortacircuitos: un patrón que deja de llamar a un servicio que no para de fallar. Tenshi no lo tiene: usa reintentos, un segundo proveedor y el estado de pago `unknown`. Mira [Patrones](PATTERNS.md).

### Credit
Crédito: la unidad que los usuarios gastan en las llamadas de IA. Los créditos viven en una billetera con un ledger en el que solo se agregan filas. Mira [Créditos de IA](modules/credits.md).

## D

### Deadlock
Bloqueo mutuo: dos transacciones que esperan una a la otra. La base de datos cancela una; Tenshi la reintenta. Mira [Transacciones y concurrencia](core/transactions-and-concurrency.md).

### DTO
Data Transfer Object (objeto de transferencia de datos): la forma de los datos que entran y salen de una ruta. Mira [Capas y una petición](core/request-lifecycle.md).

## E

### Embedding
Una lista de números que representa el significado de un texto, de modo que los textos parecidos quedan cerca. Mira [Embeddings, RAG y coincidencia semántica](modules/embeddings-and-rag.md).

### ETag
Una huella de una respuesta. Si el cliente la envía de vuelta y nada cambió, el servidor responde 304 sin cuerpo. Mira [Caché](modules/cache.md).

### Eval
Una prueba repetible del comportamiento de la IA: un conjunto de casos, una métrica y una puntuación. Mira [Prompts y evals](modules/prompts-and-evals.md).

### Event bus
Bus de eventos: el canal dentro del proceso donde las partes de la aplicación publican eventos y se suscriben a ellos (`payment.succeeded`). Mira [Patrones](PATTERNS.md).

## F

### Fail closed
Fallar cerrado: cuando algo se desconoce, se rechaza. El filtro de tenant lo hace: sin contexto de tenant, no hay datos. Mira [Multi-tenant](modules/multi-tenant.md).

### Feature flag
Interruptor de función: un interruptor que activa o desactiva una función, incluso por rol o plan, sin desplegar. Mira [Plataforma](modules/platform.md).

## G

### Guardrail
Barrera de seguridad: una comprobación alrededor de una llamada de IA (de entrada o de salida) que bloquea o limpia el contenido riesgoso. Mira [Guardrails](modules/guardrails.md).

## I

### Idempotency
Idempotencia: hacer la misma petición muchas veces tiene el mismo efecto que hacerla una sola vez. Un pago enviado 10 veces con el mismo `Idempotency-Key` se cobra una sola vez. Mira [Pagos](modules/payments.md) y [ADR 0005](adr/0005-mandatory-idempotency-key.md).

### Idempotency key
Llave de idempotencia: el valor único que envía el cliente (encabezado `Idempotency-Key`) para identificar una operación que quiere hacer una sola vez.

## J

### JWT
JSON Web Token: un texto firmado que prueba quién eres. Tenshi usa un token de acceso corto y un token de refresco más largo. Mira [Autenticación](modules/auth.md).

## L

### Lease
Reserva con tiempo límite: un derecho temporal sobre un trabajo. Un «worker» que deja de renovarlo pierde el trabajo a favor de otro «worker». Mira [Cola y trabajos](modules/queue-and-jobs.md).

### Ledger
Libro de movimientos: una tabla donde las filas solo se agregan, nunca se cambian. El saldo de créditos es la suma de sus filas. Mira [Créditos de IA](modules/credits.md) y [ADR 0006](adr/0006-append-only-credit-ledger.md).

### Lot
Lote: un grupo de créditos con su propio vencimiento (una asignación del periodo o un paquete). Mira [Créditos de IA](modules/credits.md).

## M

### MCP
Model Context Protocol: una forma estándar de que una IA use herramientas. Tenshi puede ser servidor y cliente. Mira [MCP](modules/mcp.md).

### Migration
Migración: un archivo versionado que cambia el esquema de la base de datos. Las migraciones de Tenshi son idempotentes. Mira [Módulos y el generador](core/modules-and-generator.md).

### Module
Módulo: una carpeta que agrupa rutas, entidades, migraciones y permisos, declarada con `defineModule`. Mira [Módulos y el generador](core/modules-and-generator.md).

## O

### OpenAPI
Una descripción en JSON de cada ruta de la API. Tenshi la genera a partir del código. Mira [OpenAPI](modules/openapi-and-generator.md).

### Optimistic concurrency
Concurrencia optimista: suponer que no habrá conflicto y comprobarlo al final (con una versión o una actualización condicional). Compárala con un bloqueo pesimista (`FOR UPDATE`).

## P

### Prompt injection
Inyección de prompts: texto que intenta hacer que el modelo ignore sus instrucciones. Mira [Guardrails](modules/guardrails.md).

### Prompt registry
Registro de prompts: prompts con versiones, guardados en archivos y en la base de datos, con pruebas A/B y rollback. Mira [Prompts y evals](modules/prompts-and-evals.md).

## R

### RAG
Retrieval-Augmented Generation (generación aumentada con recuperación): primero se buscan tus documentos y después se le pide al modelo que responda usando lo que se encontró. Mira [Embeddings, RAG y coincidencia semántica](modules/embeddings-and-rag.md).

### Repository
Repositorio: la clase que habla con la base de datos para una entidad. Mira [Capas y una petición](core/request-lifecycle.md).

### RRF
Reciprocal Rank Fusion (fusión de rangos recíprocos): una forma de combinar dos listas ordenadas (búsqueda por palabras clave y búsqueda vectorial) según la posición, no según la puntuación. Mira [Embeddings, RAG y coincidencia semántica](modules/embeddings-and-rag.md).

## S

### Savepoint
Punto de guardado: una marca dentro de una transacción a la que puedes volver sin perder toda la transacción. Las llamadas anidadas a `withTransaction` los usan. Mira [Transacciones y concurrencia](core/transactions-and-concurrency.md).

### Seat
Asiento: el lugar de una persona que puede entrar a una empresa: 5 asientos, 5 personas. Los miembros activos y las invitaciones pendientes usan uno cada uno. Un precio puede ser por asiento. Mira [Facturación](modules/billing.md#312-cobro-por-asiento).

### Single-flight
Una sola ejecución a la vez: cuando muchas peticiones piden a la vez el mismo valor que falta, solo una lo calcula y las demás esperan ese resultado. Mira [Caché](modules/cache.md).

### SSRF
Server-Side Request Forgery (falsificación de peticiones del lado del servidor): engañar al servidor para que llame a una dirección interna. Tenshi rechaza las direcciones privadas en los webhooks y en MCP. Mira [Webhooks](modules/webhooks.md).

### State machine
Máquina de estados: un conjunto de estados y transiciones permitidos (un pago pasa de `pending` a `succeeded`, nunca al revés). Mira [Pagos](modules/payments.md).

## T

### Tenant
Organización (tenant): una organización cuyos datos nunca deben mezclarse con los de otra. Mira [Multi-tenant](modules/multi-tenant.md).

### Transaction
Transacción: un grupo de cambios en la base de datos que ocurren todos o no ocurre ninguno. Mira [Transacciones y concurrencia](core/transactions-and-concurrency.md).

### tus
Un protocolo abierto para subidas reanudables. Mira [Subidas de archivos](modules/uploads.md).

## U

### Unit of Work
Unidad de trabajo: un patrón que agrupa los cambios en una sola transacción. Mira [Patrones](PATTERNS.md).

### Unknown (payment state)
Desconocido (estado de pago): el estado de un pago cuyo resultado el proveedor no confirmó (un timeout). Se concilia después, nunca se adivina. Mira [Pagos](modules/payments.md) y [ADR 0004](adr/0004-unknown-payment-state.md).

---
**Anterior:** [Ruta de aprendizaje](LEARNING-PATH.md) · **Siguiente:** [Índice de la documentación](README.md) · **Índice:** [Índice de la documentación](README.md)
