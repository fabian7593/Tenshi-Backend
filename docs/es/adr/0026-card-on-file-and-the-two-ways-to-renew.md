# 0026. Tenshi cobra la tarjeta guardada con los proveedores sin suscripciones, y un plan recurrente se renueva solo o se paga a mano

> English: [0026-card-on-file-and-the-two-ways-to-renew.md](../../en/adr/0026-card-on-file-and-the-two-ways-to-renew.md)

**Estado:** aceptada

## Contexto

Un plan recurrente se paga cada periodo, y los proveedores son distintos. Stripe y PayPal tienen suscripciones que cobran solas. Tilopay (el procesador de tarjetas de Costa Rica) no tiene ninguna que encaje: los planes, los precios, los cupones, los créditos y las pruebas viven en Tenshi. PayPal puede hacer las dos cosas: una suscripción que cobra sola, o una orden a la vez. De aquí salen dos problemas. Un plan pagado **un pago a la vez** no tiene a nadie que cobre el periodo siguiente, así que el cliente se olvida, y un buen producto se lo dice a tiempo y le da unos días para arreglarlo. Y un proveedor que **guarda la tarjeta por nosotros** nos da una API de cobro sin llave de idempotencia, así que un reintento después de un timeout podría cobrarle dos veces a una persona.

## Decisión

- **Tilopay guarda la tarjeta y Tenshi cobra cada periodo.** El cliente guarda la tarjeta en la página de Tilopay (`processTokenize`); de vuelta en la app, el token de la consulta se guarda y se cobra de inmediato el primer periodo (`processRecurrentPayment`); el job de renovaciones la cobra de nuevo cada periodo con las mismas reglas de toda renovación (`past_due`, `PLANS.RETRY_DAYS`, `PLANS.GRACE_DAYS`). Los planes se quedan en Tenshi, nunca como planes recurrentes de Tilopay. Lo que se guarda es `<token>|<correo>` y la marca y los últimos 4 dígitos, nunca el número; el token se quita en Tilopay cuando la suscripción termina y cuando la cuenta se borra.
- **Un cobro sin llave de idempotencia se reclama antes de hacerse.** El pago pasa de `pending` a `unknown` (bloqueado) primero, así que dos confirmaciones al mismo tiempo no pueden cobrar las dos. Una respuesta clara lo termina; **sin respuesta clara** (un timeout, un error de red, una respuesta que no es la documentada) queda `unknown` con la tarjeta a su lado y **nunca se vuelve a enviar**: la conciliación lee la orden con `consult` y lo termina.
- **PayPal se renueva de una de dos formas, elegida con `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL`** (`"manual"` por defecto, en vivo). `"manual"`: una orden por pago, el cliente paga cada periodo. `"automatic"`: una suscripción de PayPal del plan que creaste para el precio cobra sola. Solo `"automatic"` guarda la tarjeta de una prueba gratis que la pide al inicio: PayPal la guarda con una suscripción que cobra sola al terminar la prueba, que es justo lo que `"manual"` promete no hacer, así que con `"manual"` esa prueba necesita otro proveedor. El ajuste solo cambia las compras hechas después: una suscripción conserva cómo se renueva, que se lee de la suscripción (`provider_subscription_id`, un método guardado que Tenshi puede cobrar), no del ajuste.
- **Un plan pagado a mano no se deja al azar.** `PLANS.RENEWAL_NOTICE_DAYS` (7; `0` = apagado) días antes del fin el dueño recibe un aviso con un botón «Pagar ahora», y un recordatorio el último día, **una vez cada uno por fin de periodo** (se guarda el fin que se anunció, así que dos corridas del job o un job caído nunca lo envían dos veces y una renovación empieza de nuevo sin reiniciar nada). Si el periodo termina sin pago la suscripción queda `past_due` con un texto que dice que pague, y termina después de `PLANS.GRACE_DAYS`. El dueño puede pagar **antes del fin** con `POST /me/subscription/renew`: el periodo siguiente se agrega desde el fin actual, nunca desde ahora, así que pagar antes no pierde nada.
- **Cancelar y reanudar llegan a todo proveedor que renueva solo,** también en una suscripción activa, no solo en una prueba: Stripe al fin del periodo, PayPal de inmediato (no puede deshacerlo, así que reanudar deja el plan pagado a mano), y el fin de una suscripción cancelada se termina de nuevo en el proveedor.
- **El primer cobro de una suscripción de PayPal sin prueba no es una renovación.** Llega con el mismo evento de cada renovación, justo cuando se aprueba la suscripción. El adaptador marca el evento como posible apertura del periodo y una suscripción activa en la primera mitad de su periodo lo ignora. Solo marca el adaptador que tiene el problema, así que Stripe y el proveedor falso no cambian.
- **Las respuestas lo dicen** (`renews_automatically`, `renewal_notice_at`, `saves_card_for_trial`, `billing.renewal_notice_days`, `billing.paypal_renewal`) para que una web dibuje la pantalla antes del checkout.

## Alternativas consideradas

- **Usar un plan recurrente de Tilopay.** Sacaría los planes, precios, cupones y créditos de Tenshi, y un cambio de plan o un cupón en una renovación no tendrían dónde vivir. Cobrar la tarjeta guardada mantiene una sola fuente de verdad.
- **Reintentar un cobro que no tuvo respuesta.** Es la opción simple y la peligrosa: sin llave de idempotencia en el proveedor, un timeout después de un cobro que sí funcionó cobraría dos veces al cliente. Esperar a `consult` cuesta minutos y nunca dinero.
- **Un solo ajuste para todos los clientes de PayPal, aplicado a las suscripciones existentes.** Pasar a `"automatic"` obligaría a mover gente que nunca aprobó una suscripción de PayPal. Leer cómo se renueva cada suscripción de la propia suscripción es la única regla honesta.
- **Una bandera «avisado» que se reinicia al renovar.** Un reinicio puede olvidarse o correr dos veces. Guardar el fin que se anunció (`renewal_notified_for`) no necesita reinicio: un fin nuevo es un periodo nuevo.
- **Cobrarle igual al cliente de un plan manual.** No hay con qué cobrar: eso es lo que significa «pagado a mano». Lo que queda es un aviso, un botón y unos días.

## Consecuencias

- Tilopay se une a Stripe y PayPal (con `RENEWAL: "automatic"`) como proveedor que puede guardar una tarjeta para una prueba y cobrar renovaciones. El costo es que Tenshi, no el proveedor, es responsable de los reintentos y de nunca cobrar dos veces.
- Un plan pagado a mano da más trabajo de soporte que uno que se renueva solo (algunos olvidan); el aviso, el recordatorio, los días de gracia y el pago anticipado son la respuesta. `PLANS.RENEWAL_NOTICE_DAYS` y `PLANS.GRACE_DAYS` son las perillas.
- Existen dos caminos de renovación para PayPal y la documentación dice cómo elegir. Un cambio de plan con PayPal `"automatic"` o con Tilopay no se hace por el proveedor en esta fase.
- Cuatro datos de Tilopay no están en su documentación pública (el `OrderHash`, los códigos de `consult`, el significado de HTTP `300` en el cobro, si la validación de 0.10 USD se puede apagar). El adaptador no se apoya en ellos y los lista en su encabezado.

## Guías y pruebas relacionadas

- [Pagos](../modules/payments.md#33-la-tarjeta-guardada-y-las-renovaciones) (la tarjeta guardada, los 0.10 USD de la validación, `RENEWAL` de PayPal y «¿Cuál elijo?») y [Facturación](../modules/billing.md#33-las-renovaciones-quién-cobra-y-cómo-lo-sabe-el-dueño) (las dos formas de renovar, el aviso, pagar antes, los días de gracia).
- [ADR 0004](0004-unknown-payment-state.md) y [ADR 0005](0005-mandatory-idempotency-key.md): el estado `unknown` y las llaves en que se apoya esta decisión.
- `test/unit/TilopayProvider.test.ts`, `test/unit/PayPalProvider.test.ts`, `test/e2e/RenewalNotices.e2e.test.ts`.
