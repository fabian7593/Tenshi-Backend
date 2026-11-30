# 0005. La idempotency key es obligatoria para pagos y reembolsos

> English: [docs/en/adr/0005-mandatory-idempotency-key.md](../../en/adr/0005-mandatory-idempotency-key.md)

**Estado:** aceptada

## Contexto

Las redes fallan y los usuarios hacen doble clic. Si un cliente repite una petición de «crear pago», el servidor no debe cobrar dos veces. Antes, el servidor generaba una llave aleatoria cuando el cliente no enviaba ninguna, y eso hacía que un reintento pareciera un pago nuevo.

## Decisión

- El encabezado `Idempotency-Key` es **obligatorio** para crear pagos, suscripciones con pago, cambios de plan y reembolsos. Sin él, la respuesta es 400 (`IDEMPOTENCY_KEY_REQUIRED`). Mide de 1 a 100 caracteres.
- El servidor guarda un **hash SHA-256 de la petición** (`payments.request_hash`, `refunds.request_hash`). La **misma llave con una petición distinta** responde **422** (`IDEMPOTENCY_KEY_REUSED`).
- El hash se calcula a partir de **lo que envió el cliente** (una huella que no depende del orden de los campos), no de valores que el servidor deriva después, que cambian tras el primer intento y causarían falsos 422.
- La llave de un reembolso se limita al administrador (`<admin>:<key>`) y tiene un índice único. El reembolso se crea en una transacción con la fila del pago bloqueada (`FOR UPDATE`), el monto restante se calcula contando los reembolsos pendientes, y el proveedor se llama **después** de confirmar (commit).
- Diez peticiones idénticas en paralelo producen un solo pago; diez reembolsos totales en paralelo con llaves distintas producen un solo reembolso.

## Alternativas consideradas

- **Una llave generada cuando falta el encabezado.** Es cómoda, pero desactiva la protección en silencio.
- **Deduplicar por monto, usuario y ventana de tiempo.** Es una heurística: bloquea compras repetidas legítimas y deja pasar reintentos lentos.
- **Solo una llave única, sin hash de la petición.** Un error del cliente que reutilice una llave para otra petición devolvería en silencio el pago equivocado.

## Consecuencias

- Todo cliente (front end, colección de Postman, integración) debe enviar una llave y conservarla entre reintentos. La colección de Postman generada tiene variables para eso.
- Un pequeño costo por petición (un hash y una búsqueda única) y un camino 422 que documentar.
- La idea es la [idempotencia](../GLOSSARY.md#idempotency); la misma llave también alimenta el ledger de créditos ([ADR 0006](0006-append-only-credit-ledger.md)) y los trabajos («jobs») de la cola.

## Guías y pruebas relacionadas

- [Pagos y conciliación](../modules/payments.md), [Facturación](../modules/billing.md), [Transacciones y concurrencia](../core/transactions-and-concurrency.md)
- `test/unit/TransactionsAndPayments.test.ts` (`answers 400 without the key and 422 for the same key with another request`), `test/e2e/Payments.e2e.test.ts`
