# 0004. Un estado de pago `unknown` para respuestas ambiguas del proveedor

> English: [docs/en/adr/0004-unknown-payment-state.md](../../en/adr/0004-unknown-payment-state.md)

**Estado:** aceptada

## Contexto

Cuando Tenshi le pide a un proveedor de pagos que cobre o reembolse y la respuesta es un timeout, un error de red, un 5xx o un cuerpo ilegible, **no sabemos** si el dinero se movió. Marcar el pago como `failed` podría ocultar un cobro real; reintentar a ciegas podría cobrar dos veces.

## Decisión

- Todo lo que no sea un **rechazo claro** es ambiguo (`provider_unavailable`): timeout, red, 5xx, 408, un 2xx ilegible, incluso una excepción inesperada al leer una buena respuesta. El pago o reembolso pasa a **`unknown`** («por conciliar»). Solo un 4xx claro o un rechazo explícito es `failed`.
- `unknown` responde HTTP 200 con el registro real (el cliente ve `status: "unknown"`), no un 502. Un reintento con la misma idempotency key (llave de idempotencia) devuelve lo mismo.
- Mientras un usuario tenga un pago `unknown`, se rechaza un pago **nuevo** (409 `PAYMENT_BEING_VERIFIED`): con otra llave podría cobrar dos veces.
- Un trabajo de conciliación (`tenshi:payments-reconcile`) le pregunta al proveedor (`findPayment` / `findRefund`, por id o por la idempotency key que se envió) y aplica la respuesta mediante la [máquina de estados](../PATTERNS.md#state-machine-pagos). «No encontrado en el proveedor» solo se cree después de `PAYMENTS.RECONCILE_AFTER_MINUTES`, porque la petición todavía podría estar en camino.
- `unknown` cuenta como pendiente en el saldo reembolsable, así que el monto sigue reservado.
- Un proveedor que no se puede consultar (los reembolsos de Tilopay) deja el elemento en `unknown` hasta que un administrador lo resuelva (`POST /payments/:id/refunds/:refundId/resolve`, con auditoría).

## Alternativas consideradas

- **Tratar cualquier error como `failed` y dejar que el usuario reintente.** Es simple, y es incorrecto: puede cobrar doble.
- **Devolver 502 en un timeout.** El cliente no puede distinguir «no pasó nada» de «quizá se cobró».
- **Reintentar automáticamente dentro de la petición.** Esconde el problema y mantiene la petición abierta; solo es seguro con idempotencia, que la conciliación ya usa.

## Consecuencias

- Un front end debe mostrar `unknown` como «verificando».
- Los proveedores deben implementar `findPayment` y `findRefund` (o lanzar un error cuando no puedan saberlo).
- Más estados que probar y un trabajo («job») que debe seguir corriendo.

## Guías y pruebas relacionadas

- [Pagos y conciliación](../modules/payments.md), [Facturación](../modules/billing.md), [ADR 0005](0005-mandatory-idempotency-key.md)
- `test/unit/PaymentBasics.test.ts` (`"to reconcile": the state unknown and the lookups of the providers`), `test/integration/Reconciliation.test.ts`, `test/e2e/Payments.e2e.test.ts`
