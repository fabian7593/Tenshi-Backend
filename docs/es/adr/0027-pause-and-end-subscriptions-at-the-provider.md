# 0027. Una suscripción que renueva el proveedor se pausa, cambia de precio o se termina en el proveedor, y un fallo allá nunca bloquea a la empresa

> English: [0027-pause-and-end-subscriptions-at-the-provider.md](../../en/adr/0027-pause-and-end-subscriptions-at-the-provider.md)

**Estado:** aceptada

## Contexto

Stripe, y PayPal con `RENEWAL: "automatic"`, renuevan una suscripción **por su cuenta**. Tenshi pausa el cobro cuando se suspende una empresa (`paused_at`), pero hasta la fase 2.1n eso solo detenía los jobs de Tenshi: el proveedor seguía cobrando a una empresa suspendida, y seguía cobrando a una que se cerraba de inmediato. El cambio de plan tenía el mismo hueco: un cliente que subía de plan y pagaba la diferencia podía seguir cobrándose el precio viejo desde el proveedor, y Tilopay (sin suscripciones propias) no podía cobrar la diferencia. Además los proveedores no pueden lo mismo: Stripe puede pausar y mover su próximo cobro; PayPal puede suspender y activar, pero su activar no tiene fecha, así que cobraría en la fecha vieja, por días que Tenshi devolvió.

## Decisión

- **Capacidades opcionales del proveedor** (`IPaymentProvider`): `pauseRecurring`, `resumeRecurring(id, { nextBillingAt })`, `changeRecurringPlan`. Un proveedor que no las tiene se **termina** (`cancelSubscription`) y Tenshi renueva a mano desde ahí (el aviso para pagar); no se pierde nada.
- **Suspender** pausa en el proveedor (Stripe `pause_collection[behavior]=void`; PayPal `suspend`). **Reactivar** lo reanuda: Stripe quita la pausa y pone el próximo cobro en el fin del periodo nuevo (`trial_end` con `proration_behavior=none`); **PayPal se termina**, porque activarla podría cobrar días que el cliente no tuvo. **Cerrar** termina la suscripción en el proveedor (de inmediato si el cierre es ya; `cancel_at_period_end` si está programado).
- **Un proveedor que falla nunca detiene la suspensión, la reactivación ni el cierre.** El fallo se registra y el job reintenta: `subscriptions.provider_paused_at` dice lo que el proveedor ya hizo, así cada corrida hace lo que falta y una segunda corrida no hace nada (idempotente).
- **Un cambio de plan** debe dejar al proveedor cobrando el precio elegido, nunca el viejo. Tilopay cobra la diferencia con la tarjeta guardada, con las reglas de cualquier cobro (un pago sin respuesta clara queda `unknown`, nunca se manda dos veces). **Stripe cambia el precio** del ítem de su suscripción con `proration_behavior=none` (nada se cobra ahora, la próxima factura es el precio nuevo en la misma fecha): después de pagar una subida (la subida empieza un periodo nuevo en Tenshi, así que el próximo cobro también pasa a su fin con `trial_end`), al programar una bajada, y de vuelta si esa bajada se deshace. Un cambio de intervalo, o un precio sin precio de Stripe, **termina** la suscripción de Stripe, porque Stripe factura todo el precio nuevo de una vez cuando cambia el intervalo. **PayPal «automatic» se termina** con cualquier cambio y Tenshi renueva a mano.
- **Si el proveedor falla durante un cambio**, el cambio igual ocurre en Tenshi y la suscripción del proveedor se termina en su lugar (si terminarla falla, queda registrado como error): un proveedor nunca debe seguir cobrando un precio que el cliente no eligió.
- **Auditoría y evento**: `subscription.provider_changed` (`paused`, `resumed`, `ended`), auditado.
- **Valores públicos para el front end** (`public_config` en `GET /plans`: la llave publicable de Stripe, el client id de PayPal) son solo lo que el proveedor documenta como público; una prueba comprueba que ningún secreto sale en esa respuesta.
- **La marca y los 4 últimos dígitos** se leen de lo que Stripe y PayPal ya responden; la billetera de PayPal no tiene dígitos (`type: "wallet"`, `last4: null`).
- **El ciclo de prueba de un plan de PayPal** debe ser igual a `trial_days` del precio: se comprueba al crear (`400 plan_trial_mismatch`) y con `config check --online`.

## Alternativas consideradas

- **Activar de nuevo la suscripción de PayPal.** Es la opción simétrica, y cobra en la fecha vieja de PayPal. El cliente pagaría días que se le devolvieron. Terminarla cuesta un aviso para pagar; lo otro cuesta dinero que no se debe.
- **No hacer nada en el proveedor y avisar al dueño.** Era el comportamiento anterior. El cliente de una empresa suspendida sigue pagando.
- **Hacer fallar la suspensión si el proveedor falla.** Una suspensión suele ser una urgencia (abuso, contracargo). No puede depender de que un tercero esté arriba.
- **Cancelar la suscripción de Stripe y rehacerla.** Pierde el historial y el vínculo con el método de pago; `pause_collection` y `trial_end` hacen el trabajo.
- **Revisar la suscripción de PayPal al plan nuevo** (`POST .../revise`). Necesita que el comprador lo apruebe en PayPal; un comprador que nunca aprueba se queda en el plan viejo y PayPal cobra el precio viejo (más de lo elegido tras una bajada). Tenshi no puede saber a tiempo si la aprobación ocurrió. Terminarla nunca cobra un monto equivocado; el costo es un aviso para pagar cada periodo.
- **Dejar Stripe como estaba** (el comportamiento antes de la 2.1n). Stripe cobraría el precio viejo en la próxima factura: menos de lo elegido tras una subida, más tras una bajada.

## Consecuencias

- A un cliente de PayPal reactivado, o que cambia de plan, se le pide pagar el siguiente periodo a mano (el aviso de 2.1k2) en vez de que PayPal se lo cobre.
- Un cliente de Stripe que cambia de plan conserva la renovación automática cuando los dos precios tienen precio de Stripe y el mismo intervalo; si no, paga a mano desde ahí.
- El sandbox de cada proveedor (fase 2c) debe confirmar el reemplazo de `application_context` (`subscriber.payment_source.paypal.experience_context`) y las respuestas exactas de pausar y reanudar: la guía `docs/es/PAYMENTS-SANDBOX.md` dice qué revisar.
