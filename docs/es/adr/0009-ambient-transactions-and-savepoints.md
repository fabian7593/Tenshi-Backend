# 0009. Transacciones ambientales con savepoints

> English: [docs/en/adr/0009-ambient-transactions-and-savepoints.md](../../en/adr/0009-ambient-transactions-and-savepoints.md)

**Estado:** aceptada

## Contexto

Los flujos que tocan varias tablas (registrar un usuario y guardar sus consentimientos, aprobar un pago y sumar créditos, cambiar un rol y auditarlo) deben salir bien o fallar como una sola unidad. La forma clásica es pasar un manejador de transacción por cada método. En un framework por capas con repositorios genéricos eso es ruidoso, y un parámetro olvidado escribe fuera de la transacción sin avisar.

## Decisión

- La transacción en curso se guarda en un **`AsyncLocalStorage`** (`tenshi/persistance/TransactionScope.ts`). Todos los métodos de `GenericRepository` (y por tanto de `GenericService`) la usan automáticamente. `withManager(manager)` existe para indicarla de forma explícita.
- `withTransaction(work)` abre una transacción; una **llamada anidada abre un `SAVEPOINT`** (punto de guardado), así que un fallo interno deshace solo sus propias escrituras y el trabajo externo puede capturarlo y continuar.
- Una ruta marcada con **`.transactional()`** corre completa en una sola transacción: una respuesta de 400 o más, o una excepción, revierte (rollback); un éxito confirma (commit) y después envía la respuesta. Un conflicto de bloqueo reintenta toda la ruta.
- Un **deadlock (bloqueo mutuo) o un timeout de espera de bloqueo** reintenta toda la transacción más externa (`DB.TRANSACTION_RETRIES`, por defecto 2, con `DB.TRANSACTION_RETRY_DELAY_MS`, por defecto 50). Tras un conflicto solo se ejecutan `ROLLBACK`.
- Los **eventos publicados dentro esperan al commit** y se descartan si hay rollback (también si es el rollback de un savepoint), así que un suscriptor nunca ve un cambio que no ocurrió.
- Los **logs se escriben fuera de la transacción a propósito, cuando termina**, para que el log de un error sobreviva al rollback.
- Regla: nada de correos, llamadas HTTP ni subidas de archivos dentro de una transacción (no se pueden revertir y mantienen bloqueos).

## Alternativas consideradas

- **Pasar el `EntityManager` a todas partes.** Es explícito, pero verboso y propenso a errores.
- **Un decorador o interceptor por método.** Necesita un contenedor de DI y esconde los límites.
- **Sin reintentos.** Los deadlocks son normales bajo carga; reintentar es el remedio estándar, pero obliga a que el trabajo sea seguro de ejecutar dos veces.

## Consecuencias

- Los manejadores dentro de una transacción deben ser idempotentes y cortos.
- `RequestTransaction` retiene la respuesta hasta el commit, así que solo admite respuestas JSON, no flujos (streams).
- El SQL directo por otras conexiones no forma parte de la transacción.

## Guías y pruebas relacionadas

- [Transacciones y concurrencia](../core/transactions-and-concurrency.md), [Capas y una petición](../core/request-lifecycle.md), [Patrones: Unit of Work](../PATTERNS.md#unit-of-work-transacciones)
- `test/integration/Transactions.test.ts`, `test/integration/TransactionScope.test.ts`, `test/unit/TransactionsAndPayments.test.ts`, `test/e2e/Transactional.e2e.test.ts`
