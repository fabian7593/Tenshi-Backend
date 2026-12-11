# 0033. El dinero que entró nunca se pierde, y nadie paga por lo que no tiene

> English: [0033-money-that-came-in-is-never-lost.md](../../en/adr/0033-money-that-came-in-is-never-lost.md)

**Estado:** aceptada

## Contexto

Una revisión del dinero de la 2.1 encontró catorce casos con una sola causa: cada camino decidía por su cuenta qué hacer cuando el proveedor y Tenshi no coincidían.

- Una tarjeta rechazada cerraba el pago, la segunda tarjeta se cobraba, y no se entregaba nada.
- Un plan de regalo reemplazaba a uno de pago en Tenshi mientras Stripe seguía cobrando el anterior.
- Un plan anual comprado con un cupón de 100 %, o devuelto, daba su precio de lista en el siguiente cambio de plan.
- Un saldo a favor se quedaba en la fila de una suscripción que ya había terminado, así que su dueño lo perdía al comprar otro plan.

Parchar cada caso deja abierto el siguiente. La pregunta era qué regla decide cuando nadie previó el caso.

## Decisión

**El dinero que entró nunca se pierde, y nadie paga por algo que no tiene.** Todos los caminos de cobros y pagos aplican esa regla, con un solo lugar para cada decisión:

- **El proveedor decide si cobró.** Cuando confirma un cobro (su webhook firmado, o la conciliación que le pregunta; nunca una persona), un pago `failed` o `canceled` pasa a `succeeded` y se entrega. Un intento que falló en una página que sigue abierta no cierra el pago. Tenshi pregunta antes de cerrar uno, y lo que no queda claro es `unknown`. (`PaymentStateMachine`, `PaymentService.close`)
- **Lo que no se puede entregar es saldo a favor del dueño**, con su recibo y un error en el log. Nunca un pago que desaparece, nunca un plan que revive. (`SubscriptionService.keepAsCredit`)
- **El crédito sale de lo que se pagó.** `period_payments` guarda, por cada periodo y cada subida de asientos, lo que valía y lo que se pagó (el cobro más el saldo que usó). Lo que se devolvió se resta al leerlo. Si no hay nada registrado, no hay nada que devolver. (`PaidPeriods`)
- **Un pago compra solo lo que sigue teniendo sentido cuando llega.** Renueva lo que la suscripción tiene ahora, o la bajada que espera; un cambio se aplica solo si la suscripción sigue siendo la misma para la que se pidió. Todo lo demás es saldo: un pago tardío nunca baja de plan a quien ya subió. (`paymentEffect`, `changeStillApplies`)
- **De dos compras, queda la última que se pidió**, entre su dinero en el orden que entre. Lo último que quiso el dueño es cuándo lo pidió, no cuándo alguien aprobó una transferencia. Solo el pago del precio que la suscripción tiene es una renovación; otro precio comprado en una prueba gratis es una compra, así que también empieza cuando la prueba ya terminó. (`SubscriptionRepository.decidedSince`)
- **El saldo es del dueño**, en cada moneda, y se pasa a la suscripción que tenga. (`OwnerCredit`)
- **Devolver un pago quita el saldo en que se convirtió.** `payment_credits` dice cuánto de cada pago está en el saldo. La devolución y el saldo cambian en una sola transacción, con las filas bloqueadas, y nunca bajo cero. Lo que ya se usó se le avisa a la plataforma, que decide. (`OwnerCredit.takeBack`)
- **Una devolución se cuenta una vez, la avise quien la avise.** El proveedor dice el total devuelto de un pago: primero se cierran las devoluciones abiertas de Tenshi que son parte de él, y solo el resto es una nueva. (`registerProviderRefund`)
- **Lo que no cuesta nada no se pide.** Cuando el saldo o un cupón cubre todo el periodo siguiente, Tenshi lo renueva con un cobro de 0, se pague a mano o con una tarjeta guardada. Nunca si el dueño canceló, ni cuando renueva el proveedor. (`renewsForFree`, `renewFree`)
- **Lo que termina en Tenshi termina en el proveedor.** El fin es una fila escrita en la misma transacción, se hace después del commit y el job lo vuelve a pedir hasta que el proveedor lo confirme. Cancelar al final, y deshacerlo, también llegan allá, lo haga quien lo haga; cuando el proveedor ya no puede seguir, renueva Tenshi y el dueño se entera. (`ProviderEndings`, `cancelAtProvider`, `resumeAtProvider`)
- **Cuando renueva el proveedor, manda el proveedor:** su cobro empieza el periodo, sus fechas son las fechas, y su fallo es el único que dice «no pudimos cobrar tu plan». Por el silencio se pregunta, y termina en `past_due` solo después de los días de gracia.

Un pago y lo que compra se escriben en la misma transacción. A ningún proveedor se le llama dentro de una.

Es el estándar de la industria: Stripe Billing también guarda un saldo del cliente por moneda, saca el crédito del prorrateo de las facturas, y le dice al desarrollador que el fin de un Checkout, no un intento rechazado, es el fin del pago.

## Alternativas consideradas

- **Devolver solo lo que no se puede entregar.** Devuelve dinero sin que una persona mire, cuesta la comisión del proveedor, y una transferencia no se puede devolver por API. El saldo no pierde nada, y la plataforma, que recibe el aviso, todavía puede devolverlo.
- **Entregarlo igual** (iniciar el plan comprado, tenga lo que tenga ahora el dueño). Reemplazaría un plan más nuevo por uno más viejo.
- **Calcular lo pagado con las filas de `payments`.** Un pago puede pagar asientos, un cambio que usó saldo, o un periodo que un cupón pagó en parte; una suspensión mueve las fechas. Cada lector tendría que reconstruir esa historia de la misma forma. Una fila por periodo lo dice una sola vez.
- **Una billetera de dinero por dueño** (una tabla de movimientos, como la de los créditos de IA). Es el siguiente paso si algún día el saldo necesita un estado de cuenta. Hoy basta un saldo por moneda, y la columna que existe (`credit_balance`) ya lo guarda.
- **Pedirle al proveedor que termine antes de terminar en Tenshi.** Un proveedor caído no dejaría cerrar una empresa, ni que la plataforma cancele.

## Consecuencias

- Migración `MoneyRules`: tres tablas y una columna. Registra lo que se pagó por cada periodo que no ha terminado, pasa el saldo que quedó en una suscripción terminada a la actual de su dueño, y le pide al proveedor que termine las suscripciones que solo habían terminado en Tenshi. No se borra nada.
- El crédito de un cambio puede ser menor que antes: un cupón o una devolución ya no se convierten en dinero.
- Una suscripción que renueva el proveedor sigue `active` un rato después de que termina su periodo (cerca de una hora con Stripe), hasta que el proveedor dice qué pasó.
- Un cobro del proveedor que llega tarde, o de una suscripción que terminó, tiene un lugar: el saldo de su dueño. El error en el log es lo que vigila la plataforma.
- El precio de un plan ya no es lo que cobra una compra, así que `GET /me/subscription/quote` dice antes el total. Corre el código de la compra: una segunda suma se iría separando.
- `GET /me/subscription` muestra `owner_credit`, y `next_charge` también cuando renueva el proveedor (`charged_by`). Cancelar un pago puede responder `succeeded` o `unknown`.
- Devolver un pago cuyo saldo ya se usó da las dos cosas: el dueño conserva lo que compró con él. El registro de errores dice cuánto, y quitárselo es decisión de una persona.
- Otra forma de pagar el mismo plan (por año, de por vida) empieza ya, y el tiempo no usado es saldo. Un plan de por vida no se vende dos veces.
- **El límite de una respuesta que se pierde.** Cuando deshacer una cancelación le llega a Stripe y su respuesta no vuelve, la suscripción sigue cancelada en Tenshi, y el job (cada hora) le dice a Stripe otra vez que la termine. En medio, Stripe solo podría cobrar si el periodo termina en esa hora, o si el proceso muere después de la respuesta y antes de escribirla. Ese cobro no se pierde: es un periodo más, o saldo del dueño, y la suscripción se termina igual en Stripe. Cerrar ese hueco pediría escribir la intención antes de cada llamada al proveedor; no vale la pena por un cobro que ya tiene su lugar.

Mira [Cobros 3.15](../modules/billing.md#315-el-dinero-cuadra-siempre-21v) para los números y [Pagos](../modules/payments.md#3-cómo-funciona-por-dentro) para los estados. Completa la [ADR 0028](0028-one-next-charge-and-the-paid-next-period.md) y la [ADR 0027](0027-pause-and-end-subscriptions-at-the-provider.md).
