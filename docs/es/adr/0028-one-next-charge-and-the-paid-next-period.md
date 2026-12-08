# 0028. Una sola función dice cuánto cuesta el próximo periodo, y un periodo pagado por adelantado conserva su plan hasta el fin actual

> English: [0028-one-next-charge-and-the-paid-next-period.md](../../en/adr/0028-one-next-charge-and-the-paid-next-period.md)

**Estado:** aceptada

## Contexto

Hasta la fase 2.1n.2 tres lugares respondían «¿cuánto cuesta el próximo periodo?» cada uno a su manera. El aviso de pago (`subscription.renewal_due`) y el cobro que hace Tenshi solo usaban la bajada programada, el cupón y el crédito del dueño. `POST /me/subscription/renew` (pagar a mano antes del fin) cobraba el precio **actual**: un cliente al que le decían «paga 10.00» pagaba 20.00, y se ignoraban el crédito y la bajada. Pagar antes también dejaba dos preguntas abiertas: qué plan tiene el cliente entre el pago y el fin actual, y qué pasa con una bajada que ya se pagó.

## Decisión

- **Una sola función** (`nextChargeOf`, `tenshi/billing/NextCharge.ts`) devuelve el precio siguiente (el programado, si hay), el cupón, el crédito y el `total`. El aviso, el cobro automático, `POST /me/subscription/renew` y `subscription.next_charge` de `GET /me/subscription` la llaman, así que no pueden diferir.
- **`/renew` cobra `total`** con `discount_amount = discount`; un total de 0 es una renovación gratis (sin fila de pago). El pago lleva el precio y el plan del próximo periodo, `purpose: "renewal"` y el `subscription_id` actual; un pago de renovación de esa suscripción la renueva sea cual sea el plan que lleve.
- **Un periodo pagado por adelantado conserva el plan y el precio hasta el fin actual** (`current_period_start` es el fin actual). Una bajada programada que ya se pagó sigue programada: el job la aplica en el fin actual sin cobrar, da los créditos del plan nuevo una sola vez y reclama la fila del cambio para que dos corridas nunca la apliquen dos veces. `scheduled_change.applies_at` es ese fin. Deshacer una bajada pagada responde `409 next_period_paid` (el plan y el precio pagado quedarían separados); una bajada programada después de pagar espera el fin nuevo.
- **Cambiar de plan «ahora» con el próximo periodo ya pagado** (punto 4): el crédito es **exacto** cuando se conoce el periodo en curso (`subscription_periods`): lo que le queda más todo el periodo pagado (`prorateWithPaidPeriod`). Cuando no se puede saber con exactitud (no hay registro, o los registros no se tocan), la respuesta es `409 next_period_paid` con `reason` y no se cobra nada: «cambia de plan cuando empiece el periodo pagado».

- **Un cobro de 0 responde a su Idempotency-Key.** Un cobro gratis (un cupón de 100 %, o un crédito que lo cubre) escribe una fila en `subscription_free_charges`, primero y en la misma transacción que renueva; su llave única decide una carrera y una repetición responde el primer cobro (`200`, o `422` si el cuerpo es otro). El job que renueva solo usa `renewal:<suscripción>:<fin>`, así que dos corridas renuevan una vez. Por qué: un cobro de 0 también mueve dinero (gasta crédito y un uso del cupón, y la repetición podía arrancar un pago real o renovar otro periodo gratis), y «una Idempotency-Key se responde con lo guardado» es como lo hace Stripe.
- **Un periodo empieza cuando llega su fecha, nunca al pagarlo.** Pagar por adelantado mueve la ventana pero no escribe fila ni publica `billing.period_started`; un paso de mantenimiento arranca cada suscripción activa cuyo periodo ya empezó y no tiene fila (bloqueada, única por suscripción e inicio). Por qué: los créditos son del periodo que los usa; darlos al pagar dejaba a un cliente que cambiaba de plan «ahora» con los créditos del periodo que volvió como crédito, y dejaba una fila fantasma de un periodo que nunca empezó.

## Alternativas consideradas

- **Siempre 409 al cambiar «ahora» con el próximo periodo pagado.** Es simple, pero quien pagó antes y quiere un plan mayor al día siguiente esperaría hasta un mes. Los datos para ser exactos existen, así que lo exacto es mejor; el 409 queda solo para lo que no se puede saber.
- **Acreditar solo la parte sin usar de la ventana actual.** La ventana es el periodo pagado que no empezó: el cliente perdería lo pagado por el periodo en curso y por el pagado. El dinero que no se usó debe volver como crédito.
- **Aplicar la bajada de inmediato al pagarla.** El cliente pagó el precio menor pero perdería los días del plan que aún tiene.
- **Dejar deshacer una bajada pagada y reembolsar.** Un reembolso necesita al proveedor y una decisión sobre sus comisiones; no es algo que Tenshi decida en silencio.

## Consecuencias

- Un periodo en curso desactualizado (cambiado a mano en la base, o un admin que alarga `current_period_end`) hace que un cambio «ahora» responda 409 en vez de adivinar.
- Los precios archivados se pueden renovar a mano: la suscripción conserva su precio.
- `/renew` pide `Idempotency-Key` (mueve dinero).
- Un cobro de 0 tiene su propia fila (`subscription_free_charges`), así que su repetición se responde con lo guardado.
- `POST /me/subscription` pide la `Idempotency-Key` cuando el cobro es 0.
- Los créditos de un periodo pagado por adelantado llegan cuando el job lo arranca (hasta `PLANS.MAINTENANCE_INTERVAL_MINUTES` después de su fecha), no al pagar.
