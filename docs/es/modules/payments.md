# Pagos y conciliación

> **Módulos cubiertos:** `payments`
> **Nivel:** avanzado  ·  **Tiempo de lectura:** 24 min
> English: [original](../../en/modules/payments.md)

## Contenido

- [1. Qué es y para qué sirve](#1-qué-es-y-para-qué-sirve)
- [2. Un ejemplo pequeño y completo](#2-un-ejemplo-pequeño-y-completo)
- [3. Cómo funciona por dentro](#3-cómo-funciona-por-dentro)
- [4. Por qué se hizo así](#4-por-qué-se-hizo-así)
- [5. Qué protege](#5-qué-protege)
- [6. Estudia las pruebas](#6-estudia-las-pruebas)
- [7. Para entrevistas](#7-para-entrevistas)
- [8. Pruébalo tú](#8-pruébalo-tú)

## 1. Qué es y para qué sirve

El módulo `payments` mueve dinero: crea un pago con un **proveedor** (Stripe, PayPal, Tilopay, una transferencia **manual**, o uno **falso** para desarrollo), lo sigue con una **máquina de estados**, recibe los «webhooks» del proveedor, hace **reembolsos** y **concilia** (vuelve a revisar) los pagos cuyo resultado es desconocido.

Su promesa más difícil es sencilla de decir: **nunca cobrar dos veces y nunca perder un pago**, aunque la red falle, un cliente haga doble clic o el proveedor responda tarde. Los planes y las suscripciones están en la [guía de billing](billing.md); un pago exitoso es lo que inicia una suscripción.

## 2. Un ejemplo pequeño y completo

Todos los ejemplos usan el **proveedor falso** (`PAYMENTS.PROVIDERS.FAKE.ENABLED`, activo en la configuración de ejemplo): no cobra nada, tiene los cuatro flujos y se comporta como uno real. En producción **se rechaza**.

**El token de pago le dice al proveedor falso qué hacer** (un front end real obtiene un token de Stripe.js o del SDK de Tilopay; el número de tarjeta nunca toca tu servidor):

| `payment_method_token` | Resultado |
|------------------------|-----------|
| `fake_tok_success` | Cobrado al instante. |
| `fake_tok_3ds` | Necesita 3-D Secure (`requires_action`). |
| `fake_tok_decline` | Tarjeta rechazada (`failed`). |
| `fake_tok_timeout` | **Cobrado, pero la respuesta se pierde** (un timeout): el pago pasa a `unknown`. |
| `fake_tok_unreachable` | La petición nunca llega; no se cobra nada. |

**Paso 1. La llave es obligatoria.** Una petición que crea un pago sin el encabezado `Idempotency-Key` se rechaza y **no se crea nada**:

```bash
curl -X POST http://localhost:3000/me/subscription \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "plan_code": "pro", "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

```json
{
  "status": { "id": 6, "message": "Validations Error", "http_code": 400 },
  "data": null,
  "info": "Send the header Idempotency-Key (a unique text of up to 100 characters per operation, e.g. a UUID): the same key again answers the first result instead of charging twice"
}
```

**Paso 2. Paga con una llave.** El front end crea una llave por operación (un UUID) y la reutiliza en un reintento.

```bash
curl -X POST http://localhost:3000/me/subscription \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -H "Idempotency-Key: {{unique_key}}" \
  -d '{ "plan_code": "pro", "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "payment": {
      "id": 2852,
      "reference": "PAY-ZLX85VDTBQ",
      "user_id": "608c0852-6b7c-45ce-ac98-a6fb5c964099",
      "amount": 700,
      "amount_display": "7.00",
      "currency": "USD",
      "status": "succeeded",
      "flow": "direct",
      "provider": "fake",
      "purpose": "subscription",
      "plan_code": "pro",
      "subscription_id": 1041,
      "amount_refunded": 0,
      "failure_reason": null,
      "created_date": "2026-11-30T00:09:36.000Z",
      "succeeded_at": "2026-11-30T00:09:36.000Z",
      "next_action": { "type": "none" }
    },
    "next_action": { "type": "none" },
    "subscription": { "id": 1041, "plan_code": "pro", "status": "active", "...": "..." }
  },
  "info": "Follow next_action to pay; the plan starts when the payment succeeds"
}
```

| Campo | Significado |
|-------|-------------|
| `amount` | Unidades menores (centavos). Viene del **plan**, nunca de la petición. |
| `reference` | Un id público (`PAY-` más 10 caracteres sin parecidos) para mostrar al cliente y para encontrar el pago en el proveedor. |
| `status` | Uno de los estados de la sección 3. |
| `flow` | `direct` (un token que paga al instante), `redirect` (la página del proveedor), `embedded` (un widget en tu página) o `manual` (una transferencia bancaria aprobada por un admin). |
| `purpose` | Para qué es el dinero: `subscription`, `change` (un cambio de plan) o un propósito registrado por otro módulo. |
| `next_action` | Lo que el front end debe hacer ahora: `none`, `authenticate`, `redirect`, `embedded` o `manual_instructions`. |
| `amount_refunded` | Total ya reembolsado. |

Enviar la **misma llave con la misma petición** responde el mismo pago otra vez, sin un segundo cobro. La misma llave con **otra** petición se rechaza con `422` y no cambia nada:

```json
{ "status": { "id": 14, "message": "Unprocessable Entity", "http_code": 422 }, "data": null,
  "info": "This Idempotency-Key was already used with a different request: use a new key for a new operation" }
```

**Paso 3. 3-D Secure y el webhook.** Con `fake_tok_3ds` el pago queda en `requires_action` y `next_action` le dice al front end que autentique:

```json
{
  "payment": { "id": 2853, "status": "requires_action", "amount": 700, "provider": "fake", "...": "..." },
  "next_action": {
    "type": "authenticate",
    "provider": "fake",
    "client_secret": "<client-secret>",
    "url": "https://checkout.fake.invalid/pay/3ds?payment=fake_pay_GprL0F24MDtAHdgD"
  },
  "subscription": null
}
```

Cuando el cliente termina, el proveedor llama a Tenshi (un **webhook**). El proveedor falso firma sus webhooks como uno real, con el encabezado `Fake-Signature: t=<timestamp>,v1=<HMAC-SHA256 of "<timestamp>.<body>">`:

```bash
curl -X POST http://localhost:3000/payments/webhooks/fake \
  -H "Fake-Signature: {{signature}}" -H "Content-Type: application/json" \
  -d '{ "id": "evt-1", "type": "payment.succeeded", "data": { "payment_id": "fake_pay_GprL0F24MDtAHdgD", "amount": 700, "currency": "USD" } }'
```

```json
{ "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "received": 1, "duplicates": 0 }, "info": "Webhook received" }
```

Los proveedores repiten los webhooks. El mismo evento otra vez se responde `200` y se **ignora**:

```json
{ "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "received": 0, "duplicates": 1 }, "info": "Webhook already received: it is processed only once" }
```

Una petición con una firma incorrecta recibe `400 "Invalid webhook signature"`. Después de que la cola procesa el evento, `GET /me/payments/{{id}}` responde `"status": "succeeded"` con un `succeeded_at`, y la suscripción queda activa.

**Paso 4. La respuesta que nunca llegó (`unknown`).** Con `fake_tok_timeout` el proveedor **cobró** pero la respuesta se perdió. Tenshi no puede saberlo, así que **no** marca el pago como fallido. Responde `200` con `unknown`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "payment": {
      "id": 2854, "reference": "PAY-Z2FKWF9RMX", "amount": 700, "status": "unknown",
      "flow": "direct", "provider": "fake", "failure_reason": "provider_unavailable",
      "subscription_id": null, "next_action": { "type": "none" }, "...": "..."
    },
    "next_action": { "type": "none" },
    "subscription": null
  },
  "info": "The payment provider did not answer in time: the payment is being verified (status unknown). Check it with GET /me/payments/:id; do not pay again"
}
```

Mientras tanto el cliente no puede cometer el mismo error dos veces. Un pago nuevo, incluso con una llave **distinta**, se rechaza con `409`:

```json
{ "status": { "id": 17, "message": "Conflict", "http_code": 409 }, "data": { "reason": "payment_being_verified" },
  "info": "A payment of yours is being verified with the provider (it did not answer in time): wait a few minutes and check GET /me/payments" }
```

Un cliente decide por `data.reason: "payment_being_verified"` (desde la 2.1), nunca por el texto ni por «un `409` sin reason»: hay otros `409` (una transición inválida, una suscripción ya cancelada). La pantalla dice que el último pago pudo haberse hecho y no ofrece pagar otra vez.

Cancelarlo también da `409` (`"The payment is being verified with the provider: it cannot be canceled now"`). Cuando corre el **trabajo de conciliación**, le pregunta al proveedor y encuentra el pago por la idempotency key que envió:

```json
{
  "data": {
    "id": 2854, "reference": "PAY-Z2FKWF9RMX", "amount": 700, "status": "succeeded",
    "subscription_id": 1043, "failure_reason": null, "succeeded_at": "2026-11-30T00:09:37.000Z",
    "next_action": { "type": "none" }, "proofs": []
  },
  "info": "Get Entry Successful"
}
```

**Paso 5. Un pago manual** (una transferencia bancaria, SINPE Móvil...). No hay proveedor al que llamar: Tenshi responde las instrucciones con la referencia y espera a un admin.

```json
{
  "payment": { "id": 2855, "reference": "PAY-NYQ5E9LF8M", "status": "pending", "flow": "manual", "provider": "manual", "...": "..." },
  "next_action": {
    "type": "manual_instructions",
    "method": "SINPE_MOVIL",
    "reference": "PAY-NYQ5E9LF8M",
    "amount": 700,
    "currency": "USD",
    "amount_display": "7.00 USD",
    "instructions": {
      "label": "SINPE Movil",
      "phone": "8888-0000",
      "account_name": "Empresa Ejemplo S.A.",
      "instructions": "Send the amount by SINPE Movil to the phone shown, write the reference in the description and upload the receipt."
    },
    "upload_url": "/me/payments/2855/proof"
  }
}
```

El cliente sube el comprobante (`POST /me/payments/:id/proof`, una imagen) y un admin decide: `POST /payments/:id/approve` con `{ "note": "received in the bank statement" }` da `"status": "succeeded"`, `"info": "Payment approved"` e inicia el plan; `POST /payments/:id/reject` con un `reason` lo deja en `failed`. Ambos quedan escritos en la auditoría de seguridad. Nadie tiene que vigilar una lista: a tu equipo se le avisa cuando llega el comprobante, y al cliente cuando decides ([3.2](#32-recibos-y-la-configuración-de-la-prueba)).

**Paso 6. Reembolsos.** El admin reembolsa una parte del pago (el `Idempotency-Key` también es obligatorio aquí):

```bash
curl -X POST http://localhost:3000/payments/2852/refund \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Idempotency-Key: {{unique_key}}" \
  -H "Content-Type: application/json" -d '{ "amount": 200, "reason": "goodwill" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "payment": { "id": 2852, "amount": 700, "status": "partially_refunded", "amount_refunded": 200, "...": "..." },
    "refund": {
      "id": 504, "payment_id": 2852, "amount": 200, "currency": "USD", "status": "succeeded",
      "reason": "goodwill", "created_by": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "failure_reason": null, "created_date": "2026-11-30T00:09:37.000Z"
    }
  },
  "info": "Refund registered"
}
```

Pedir más de lo que queda (aquí 600 cuando quedan 500) responde `400`: `"At most 500 minor units are left to refund"`. Un cliente que llama a la misma ruta recibe `403`. Si omites `amount`, se reembolsa todo lo que queda.

## 3. Cómo funciona por dentro

**La máquina de estados** (`tenshi/payments/PaymentStateMachine.ts`) es el **único** lugar que dice cómo puede cambiar un pago. Todo lo que cambia `payments.status` (la respuesta del proveedor, un webhook, la conciliación, un admin) pasa por `assertTransition`.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> requires_action
    pending --> unknown
    pending --> succeeded
    pending --> failed
    pending --> canceled
    requires_action --> pending
    requires_action --> unknown
    requires_action --> succeeded
    requires_action --> failed
    requires_action --> canceled
    unknown --> pending
    unknown --> requires_action
    unknown --> succeeded
    unknown --> failed
    unknown --> canceled
    succeeded --> partially_refunded
    succeeded --> refunded
    partially_refunded --> partially_refunded
    partially_refunded --> refunded
    failed --> succeeded: el proveedor confirma el cobro
    canceled --> succeeded: el proveedor confirma el cobro
```

`failed`, `canceled` y `refunded` son **finales** para Tenshi, con una excepción desde la 2.1 ([ADR 0033](../adr/0033-money-that-came-in-is-never-lost.md)): cuando **el proveedor** confirma que cobró (su webhook firmado, o la conciliación; nunca una persona), un pago `failed` o `canceled` pasa a `succeeded` y se entrega lo que se compró. El dinero que entró nunca se queda en un pago cerrado. Si ya no se puede entregar, es saldo a favor del dueño ([Cobros 3.15](billing.md#315-el-dinero-cuadra-siempre)). Un webhook tardío que ya no encaja (un "failed" después de "succeeded") lo rechaza la máquina y se guarda como `ignored` con el motivo `A payment cannot go from succeeded to failed`. El mismo estado otra vez no es un cambio (los proveedores repiten eventos). De `unknown` ("por conciliar") solo se sale por la **conciliación**.

**Una tarjeta rechazada no es el final del pago.** En la página del proveedor (Stripe Checkout, el Payment Element) un cliente al que le rechazan la tarjeta prueba con otra. Stripe avisa cada intento con `payment_intent.payment_failed`: el pago sigue `pending`, y `failure_reason` dice por qué falló el último intento. Lo que lo cierra es el fin de esa página: `checkout.session.expired` o `checkout.session.async_payment_failed` (un pago bancario que se rechazó). Antes, la primera tarjeta rechazada cerraba el pago como `failed`, y la segunda se cobraba y no entregaba nada.

*Ejemplo.* A las 10:00 el cliente abre el Checkout de US$90.00. A las 10:01 le rechazan la Visa: `status: "pending"`, `failure_reason: "card_declined"`. A las 10:02 paga con su Mastercard: `status: "succeeded"`, y el plan queda activo. La pantalla puede decir «tu tarjeta fue rechazada» mientras la página sigue abierta, y no debe ofrecer otro pago.

**Cancelar pregunta antes.** Tenshi le pide al proveedor que cancele y lee lo que tiene antes de cerrar un pago: el que cancela el cliente, y los abandonados que cierra el job.

| Lo que dice el proveedor | El pago pasa a |
|---|---|
| Nadie pagó | `canceled` |
| Se cobró un momento antes | `succeeded`, y se entrega lo que se compró |
| Nada (un timeout), o se niega y el cobro sigue en espera | `unknown`: la conciliación vuelve a preguntar y decide |

Por eso `POST /me/payments/:id/cancel` puede responder `succeeded` o `unknown`: la pantalla muestra el estado que llega, nunca «cancelado» por su cuenta.

**Adapter + Factory.** Cada proveedor es una clase que implementa `IPaymentProvider` (`tenshi/payments/providers/`): `createPayment`, `retrievePayment`, `confirmPayment`, `cancelPayment`, `refund`, `findPayment`, `findRefund`, `parseWebhook` y `capabilities()` (qué flujos soporta). `PaymentProviderFactory.forName("stripe")` revisa la configuración (un proveedor apagado responde `404` con la llave que lo enciende) y devuelve el adaptador, reutilizado mientras su configuración no cambie. `PaymentService` nunca sabe con qué proveedor habla. Para agregar uno, escribe una clase que implemente la interfaz y agrégala al `switch` de la fábrica (o usa `PaymentProviderFactory.useProvider()` en las pruebas).

| Proveedor | Flujos | Notas |
|-----------|--------|-------|
| `fake` | direct, redirect, embedded, manual | Solo desarrollo y pruebas; se rechaza en producción. |
| `stripe` | direct (con 3-D Secure), redirect (Checkout), embedded (Payment Element) | Stripe puede renovar suscripciones por sí mismo. Guarda un método para una prueba. |
| `paypal` | redirect | Orders v2; el webhook se verifica llamando a PayPal. Con `RENEWAL: "automatic"` un plan recurrente es una suscripción de PayPal que se renueva sola, y también puede guardar el método de una prueba (una Billing Subscription con un ciclo de prueba). Con `"manual"` (por defecto) no guarda el método de una prueba. |
| `tilopay` | redirect, embedded | Su webhook es solo una pista: el pago se vuelve a leer. Guarda la tarjeta en su propia página y Tenshi cobra cada periodo (mira [la tarjeta guardada](#tilopay-la-tarjeta-guardada)). |
| `manual` | manual | Instrucciones de `PAYMENTS.PROVIDERS.MANUAL.METHODS`; un admin aprueba. |

**PCI.** Ningún método recibe un número de tarjeta. El flujo `direct` recibe un **token** creado en el navegador por la propia biblioteca del proveedor, así que los datos de la tarjeta van del cliente al proveedor y tu servidor se queda fuera del alcance más pesado de PCI DSS.

**Crear un pago** (`PaymentService.startPayment`):
1. Revisa que el proveedor esté activo y soporte el flujo, que el monto sea un entero positivo y que la moneda sea ISO 4217.
2. Exige `Idempotency-Key` (de 1 a 100 caracteres). La llave guardada es `<user>:<key>` (índice único). También guarda un **hash SHA-256 de la petición**: la misma llave con la misma petición devuelve el primer pago; con otra petición es un `422`.
3. Si el usuario ya tiene un pago `unknown`, lo rechaza (`409`).
4. Guarda el pago como `pending` (con su llave única), **y luego** llama al proveedor con su propia idempotency key `payment:<id>`. Si dos peticiones idénticas llegan en el mismo instante, la segunda choca con el índice único y recibe el primer pago.
5. Si el proveedor responde con un **rechazo claro** (tarjeta rechazada), el pago pasa a `failed`. Si responde con un timeout, un error de red, un 5xx o un cuerpo ilegible, pasa a `unknown`, nunca a `failed`: el proveedor pudo haber cobrado.
6. El resultado pasa por `applyStatus` (la máquina de estados). Los eventos (`payment.succeeded`...) esperan el commit; el módulo del propósito (billing inicia la suscripción) se ejecuta **dentro** de la transacción del pago, con su fila bloqueada.

**A dónde vuelve el cliente.** La página del proveedor manda el navegador a `PAYMENTS.RETURN_URL` (o `CANCEL_URL`) con `?payment=<referencia>`. Si el pago se hizo en el dominio propio de una empresa, la petición lo dice con `return_host` y solo cambia el dominio: `https://app.agency.com/billing/return?payment=...`. Solo vale si ese host abre ahora la empresa activa; cualquier otro valor se ignora y el cliente vuelve al dominio principal, así que nunca es una redirección abierta y nunca frena un pago. El mismo `Idempotency-Key` con otro `return_host` es el mismo pago: conserva la dirección de la primera petición. El detalle y un ejemplo, en [multi-tenant 3.9](multi-tenant.md#39-dominio-propio). Si un módulo tuyo inicia pagos con `startPayment`, comprueba el host con `organizationDomainService().returnDomainOf(host, organizationId)` y pasa la respuesta como `returnDomain`.

**Webhooks** (`POST /payments/webhooks/:provider`, público, con límite de peticiones por IP):
1. El adaptador verifica la petición (una firma con marca de tiempo, o preguntándole al proveedor). Una firma mala es `400`.
2. Cada evento se guarda **una sola vez** en `payment_events` (único por proveedor e id de evento) y se crea un trabajo («job») de cola `payments.process_event`. La respuesta es rápida, porque los proveedores reintentan los endpoints lentos.
3. El «worker» aplica el evento a través de la máquina de estados. Un evento que no encaja se marca `ignored`, igual que uno para un pago desconocido.

**Conciliación** (trabajo `tenshi:payments-reconcile`, cada 15 minutos, `PaymentMaintenance.reconcile`):
- A los pagos pendientes con más de `PAYMENTS.RECONCILE_AFTER_MINUTES` (30) se les pregunta a su proveedor (un webhook que nunca llegó, un cliente que cerró la pestaña).
- Cada pago y reembolso `unknown` se busca con `findPayment` / `findRefund` por su id o por la idempotency key que envió. **Lo que el proveedor sabe se aplica de inmediato.** "No está allí" solo se cree después de `RECONCILE_AFTER_MINUTES` (la petición podría seguir en camino), y entonces el pago pasa a `failed` o el reembolso libera su monto.
- Un proveedor que no puede responder lo deja `unknown`. A Tilopay no se le puede preguntar por un reembolso; un admin decide con `POST /payments/:id/refunds/:refundId/resolve` (auditado como `payment.refund_resolved`).
- Los pagos pendientes con más de `PAYMENTS.PENDING_EXPIRE_HOURS` (72) se cancelan, después de preguntarle a su proveedor; los manuales con un comprobante en espera se mantienen, y los `unknown` nunca se abandonan.
- El job `tenshi:subscriptions` pregunta también por las **renovaciones**: cuando una suscripción que Stripe o PayPal renueva por su cuenta pasó 3 horas de su fin sin noticias, lee esa suscripción en el proveedor (`subscriptionNews`) y aplica lo que su webhook perdido habría dicho, una sola vez.

**Reembolsos** (`PaymentService.refund`): en **una transacción**, con el pago bloqueado (`FOR UPDATE`), lee el reembolso de esa llave, calcula lo que queda (contando los reembolsos pendientes y `unknown` como gastados) y crea un reembolso pendiente. Al proveedor se le llama **después** del commit. Cuando el proveedor responde, confirmar el reembolso y sumarlo al pago ocurre en la **misma** transacción, con el pago bloqueado otra vez. Un reembolso tiene su propia llave `<admin>:<key>` con un índice único. La misma transacción quita lo que dio la compra: los créditos de IA sin usar de un paquete, y el saldo del dueño en que se había convertido ese pago ([cobros 3.15](billing.md#315-el-dinero-cuadra-siempre)). Un reembolso hecho en el panel del proveedor llega por su webhook y sigue los mismos pasos: lo que Tenshi todavía no sabe se cuenta con el pago bloqueado, así que un aviso que llega dos veces, en el mismo instante que otro, o antes que la respuesta al reembolso hecho en Tenshi, cuenta una sola vez: lo que cerró el aviso no lo vuelve a abrir una respuesta tardía. Ese aviso dice el **total** devuelto del pago (`charge.amount_refunded` de Stripe, `total_refunded_amount` de PayPal), así que primero se cierran los reembolsos de Tenshi sin respuesta y solo el resto se anota como uno nuevo ([cobros 3.15](billing.md#315-el-dinero-cuadra-siempre)).

**Aprobación manual** (aprobar y rechazar) también corre en una transacción con el pago bloqueado: cinco admins que presionan "aprobar" a la vez dan un éxito y cuatro `409`. La plataforma (el permiso `payment.update` con alcance `platform`) decide las transferencias de todas las empresas sin entrar a ellas: una compra, una renovación y un cambio de plan, aprobados o rechazados.

**Códigos de estado de los errores:** `404` proveedor apagado o desconocido; `400` petición, flujo, monto o firma malos, y un `Idempotency-Key` faltante; `409` transición inválida, un pago en verificación (`data.reason: "payment_being_verified"`); `422` llave reutilizada; `503` proveedor sin configurar (`data.reason: "provider_not_configured"`); `502` el proveedor falló (sus detalles solo van al registro del servidor), y `data.reason` dice si se pudo haber cobrado algo: `provider_refused` (dijo que no, no se cobró nada) o `provider_unavailable` (no dio una respuesta clara: repite con la **misma** llave); cualquier otra cosa `500` con una referencia.

**Configuración** (`PAYMENTS`, todo se aplica en vivo; tabla completa en [la referencia de configuración](../CONFIGURATION.md)): `DEFAULT_PROVIDER`, `CURRENCY` (`USD`: la única moneda del proyecto, ver [Una sola moneda para todo el proyecto](billing.md#317-una-sola-moneda-para-todo-el-proyecto)), `RETURN_URL`, `CANCEL_URL`, `TIMEOUT_MS` (15000), `RECONCILE_AFTER_MINUTES` (30), `PENDING_EXPIRE_HOURS` (72), `PROOF_MAX_MB` (5; `GET /app/capabilities` se lo da a la web como `billing.proof_max_bytes`, con los tipos aceptados en `billing.proof_types`), `WEBHOOK_RATE_LIMIT`, `RECEIPTS` (`EMAIL`, `PREFIX`, los datos del `SELLER` y las `FONTS` del PDF) y `PROVIDERS.<NAME>.*`. Los secretos vienen de variables de entorno, `TENSHI_PAYMENTS_<NAME>_<KEY>`.

**Rutas.** Cliente, con un JWT: `GET /me/payments` (modo de una persona: los suyos. Modo multiempresa: solo los de la empresa activa, todos para quien tiene `organization.billing`, como sus recibos, y los propios para cualquier otro; un pago hecho para otra empresa responde `404` desde aquí), `GET /me/payments/:id`, `POST /me/payments/:id/confirm`, `/cancel`, `/proof`, `GET /me/payments/:id/proofs/:proofId/file`, `GET /me/receipts`, `/me/receipts/get?id=`, `/me/receipts/pdf?id=`. Admin, con `payment.get_all`, `payment.get_by_id`, `payment.update`: `GET /payments`, `GET /payments/:id`, `/payments/:id/receipt`, `/payments/:id/receipt/pdf`, `POST /payments/:id/refund`, `/approve`, `/reject`, `/refunds/:refundId/resolve`. Públicas: `POST /payments/webhooks/:provider` y (solo con el proveedor falso encendido) las páginas del checkout `GET /payments/fake/checkout`, `/embedded`, `/3ds` y `POST /payments/fake/checkout/:payment/:result`. El pago de otro usuario responde `404`. `GET /payments` y `GET /payments/:id` también dicen quién pagó: `organization` (`{ id, name }`, `null` en modo single) y `payer` (`{ id, name, email }`, `null` si la cuenta ya no existe), y `plan_name`, el nombre del plan en el idioma de la petición. `GET /payments?payer=` encuentra los pagos por una parte del nombre o del correo de quien pagó, o del nombre de la empresa (un `%` o un `_` es una letra, no un comodín); `?user_id=` deja los de una cuenta. Las rutas del cliente no los llevan.

### Las APIs de los proveedores que sigue este código

Revisado contra la documentación oficial (las pruebas nunca llaman a un servicio real: usan dobles de fetch y servidores falsos).

- **Stripe** ([changelog](https://docs.stripe.com/changelog)). Cada llamada lleva `Stripe-Version` (por defecto `2026-11-18.endive`; cámbiala con `PAYMENTS.PROVIDERS.STRIPE.API_VERSION`), así una actualización de tu cuenta nunca cambia la integración por sorpresa. Pon la misma versión en el endpoint de webhooks del panel. Desde `2026-09-30.endive` Stripe quitó `payment_method_types` (responde `400 payment_method_types_no_longer_supported`): el flujo directo manda `allowed_payment_method_types[0]=card` desde `2026-07-29` y conserva el campo viejo para una versión fijada anterior. Los PaymentIntents, los reembolsos, la API Search de la conciliación y la firma `Stripe-Signature` no cambiaron.
- **PayPal** ([Orders v2](https://developer.paypal.com/docs/api/orders/v2/), [webhooks](https://developer.paypal.com/api/rest/webhooks/rest/)). `POST /v2/checkout/orders` con `payment_source.paypal.experience_context`, captura al aprobar, reembolso de la captura y `PayPal-Request-Id` como llave de idempotencia. El webhook se verifica con `POST /v1/notifications/verify-webhook-signature`, y `webhook_event` se devuelve **byte por byte** como exige PayPal: el texto crudo de la petición va dentro del cuerpo, nunca una copia vuelta a serializar.
- **Tilopay** ([OpenAPI](https://tilopay.com/developers/openapi.json), versión `v1`). `login`, `loginSdk`, `processPayment`, `consult` y `processModification` con los campos documentados. Sus webhooks son solo una pista: el pago se vuelve a leer con `consult` antes de cambiar nada.

Lo que ninguna prueba puede demostrar sin una cuenta del proveedor (una corrida en sandbox de cada flujo, webhooks reales con firmas reales, un reembolso parcial en Tilopay) no está en la suite a propósito. Córrelo con tus propias llaves de sandbox: `npm run test:sandbox -- --provider=stripe`, apagado por defecto ([guía](../PAYMENTS-SANDBOX.md)).

### 3.2 Recibos y la configuración de la prueba

**Un recibo por cada pago que salió bien** (`tenshi/payments/Receipts.ts`, tabla `receipts`). Cuando `applyStatus` pasa un pago a `succeeded`, emite el recibo **en la misma transacción**, así que un pago nunca queda exitoso sin su recibo y nunca existe un recibo de un pago que se revirtió. Un pago de monto `0` (la configuración de una prueba, un plan pagado por completo con crédito o cupón) no tiene recibo. El número es `<PREFIJO><AÑO>-<6 dígitos>` (`R-2026-000123`; `PAYMENTS.RECEIPTS.PREFIX` y el año en la zona `PLANS.TIMEZONE`), contado en `receipt_counters` con una fila por prefijo y año. El número se toma **primero**, con sentencias que bloquean (`INSERT ... ON DUPLICATE KEY UPDATE`, luego `UPDATE ... LAST_INSERT_ID(last_number + 1)`), antes de que la transacción lea nada: diez pagos en el mismo instante reciben diez números distintos, y si la transacción se revierte el contador se revierte con ella, así que **no hay huecos**. (Leer primero chocaría con el aislamiento por instantáneas de MariaDB 11.6 y fallaría con el error 1020 en vez de esperar.) Emitir es idempotente: la llave única de `payment_id` hace que un webhook repetido o una conciliación nunca creen un segundo recibo.

**El recibo es una foto.** `receipts.snapshot` es un JSON con el vendedor (`PAYMENTS.RECEIPTS.SELLER`), el comprador (los datos de facturación del dueño cuando existen, si no el nombre y el correo de la cuenta), las líneas (plan e intervalo, un cambio de plan con su prorrateo, un paquete de créditos, o solo "Pago"), el descuento, el crédito aplicado, el total, el método de pago (solo marca y últimos 4 dígitos) y el idioma de quien pagó. Cambiar después los datos de facturación, el plan o el precio **no cambia un recibo ya emitido**. Un reembolso tampoco cambia el número: cuando se lee un recibo, los reembolsos exitosos se agregan como notas ("Reembolso de USD 3.00 el 10 de marzo de 2026"), en el idioma del recibo.

**Dónde se lee.** `GET /me/receipts` (una página, el más nuevo primero), `GET /me/receipts/get?id=` y `GET /me/receipts/pdf?id=` para el dueño (en modo multiempresa la organización, con `organization.billing`: un miembro sin ese permiso recibe `403` y otra organización recibe `404`). `GET /payments/:id/receipt` y `/pdf` son de la plataforma, con el permiso de los pagos. El PDF se hace con `pdfkit` (una dependencia normal; el archivo se produce en memoria, no se escribe nada en disco), en el idioma de quien pagó cuando se emitió (uno de los cinco de [Idiomas](i18n.md)), con `ñ`, tildes, `ã`, `¿`, `¡` y `€`; un carácter que la fuente estándar no puede imprimir se muestra como `?`. El chino y el japonés necesitan un archivo de fuente tuyo, `PAYMENTS.RECEIPTS.FONTS`; sin él, el PDF sale en el idioma por defecto y la venta sigue ([cómo ponerlo](i18n.md#el-pdf-del-recibo-en-chino-y-japonés)). La respuesta es `application/pdf` con `Content-Disposition: attachment; filename="<número>.pdf"`. Se puede agregar un logo con `PAYMENTS.RECEIPTS.SELLER.LOGO_PATH` (PNG o JPEG; un archivo que no se puede leer se ignora, el recibo nunca falla por eso). Las pruebas leen el texto de vuelta desde el PDF.

**El correo.** Con `PAYMENTS.RECEIPTS.EMAIL` activo (por defecto), el evento `receipt.issued` (auditado) hace que el suscriptor `payments:receipt-email` envíe `paymentReceiptEmail` con el PDF adjunto a quien pagó y, cuando es otra dirección, al correo de facturación del dueño. Corre **después del commit** y **un correo que falla se registra y nunca hace fallar el pago**. Con el ajuste apagado no se envía correo y el recibo igual existe.

**A quién se le avisa de un pago.** Dos avisos van a **tu equipo**: los súper admins y los roles de plataforma con `payment.update`, en la app y por correo, con un botón que abre el pago (`EMAIL.LINKS.REVIEW_PAYMENT`). Dos van al **cliente**: la persona que pagó y quien paga en la empresa.

| Cuándo | Aviso | Quién |
|---|---|---|
| un cliente subió el comprobante de una transferencia (evento `payment.proof_uploaded`; solo el primero de cada pago) | `TRANSFER_TO_REVIEW` | tu equipo |
| se aprobó la transferencia | `TRANSFER_APPROVED`: en la app; por correo solo cuando no sale un recibo por correo, para que nadie lea lo mismo dos veces | el cliente |
| se rechazó la transferencia | `TRANSFER_REJECTED`: con el `reason` que escribiste y qué hacer ahora. Una transferencia que solo venció no manda nada | el cliente |
| entró o salió dinero de una forma que ninguna regla puede resolver (evento `payment.needs_attention`) | `PAYMENT_NEEDS_ATTENTION`: qué pasó y qué hay que decidir | tu equipo |

El `reason` de `payment.needs_attention` dice cuál caso es:

| `reason` | Qué pasó | Qué hacer |
|---|---|---|
| `wrong_amount` | el proveedor dice que se pagó otro monto; no se entregó nada | revísalo allá y devuélvelo |
| `paid_less` | un cambio de plan contó dinero que se devolvió mientras esperaba el pago | decide si pides la diferencia |
| `kept_as_credit` | se cobró, pero ya no se podía entregar lo que compró; el dinero quedó como saldo a favor del cliente | pregúntale si prefiere que se lo devuelvas |
| `no_credit` | lo mismo, y el dinero no tiene dónde quedar | devuélvelo en el proveedor |
| `refund_spent` | se devolvió, pero una parte de ese dinero ya había pagado otra cosa | decide si cobras esa parte |
| `refund_failed` | el proveedor no aceptó la devolución: el cliente sigue esperando | devuélvelo otra vez |

Una **disputa** (el cliente le pidió al banco que le devuelva el dinero) no tiene aviso en Tenshi: la manda tu proveedor, y se responde en su panel. Deja encendidos sus correos, con una dirección que alguien lea. Todos los avisos de tu SaaS: [la lista completa](notifications-and-email.md#qué-avisos-manda-tu-saas).

**Privacidad.** La exportación de la cuenta incluye los recibos que el usuario pagó. Al eliminar la cuenta el recibo se queda (la contabilidad de un negocio normalmente debe guardarse): en modo single se quita el comprador dentro de la foto y el dueño pasa a ser el id anónimo; en modo multiempresa el comprador es la empresa, así que se queda, y solo se olvida a la persona que pagó. Mira [Privacidad](privacy.md).

**La configuración de la prueba.** Una prueba gratis que pide la tarjeta al inicio (`PLANS.TRIAL_PAYMENT_METHOD = "start"`, mira [Facturación](billing.md#32-la-prueba-la-tarjeta-al-inicio-o-al-final)) es un pago de propósito `trial_setup`, monto `0`. El proveedor **guarda un método de pago sin cobrarlo** (nueva capacidad `setupPaymentMethod`: `fake`, `stripe` y `tilopay` sí; `paypal` solo con `RENEWAL: "automatic"`, porque PayPal guarda el método con una suscripción que cobra sola al terminar la prueba; `manual` no; un proveedor que no puede responde `400` para este propósito). Cuando sale bien, dentro de la misma transacción, la facturación crea la prueba y la suscripción `trialing` y guarda el método (con su marca y últimos 4 dígitos, para el aviso). Stripe usa Checkout en modo suscripción con `trial_period_days` y `payment_method_collection=always`; PayPal crea una Billing Subscription a partir del plan del precio (`PROVIDER_PRICE_IDS.PAYPAL`, un plan con un ciclo de prueba que creas en PayPal) y lee los eventos `BILLING.SUBSCRIPTION.*` y `PAYMENT.SALE.COMPLETED`. Cuando una suscripción así se renueva, el proveedor la cobra y el webhook crea el pago (y su recibo) con el plan y el precio de la suscripción; un evento que llega dos veces crea un solo pago. **Cancelar durante esa prueba** no cobra nada y mantiene el acceso hasta que la prueba termina, de la forma que documenta cada proveedor: a Stripe se le manda `cancel_at_period_end=true` (termina su suscripción al acabar la prueba, con `customer.subscription.deleted`) y reanudar la vuelve a `false`; PayPal no tiene cancelar al final del periodo, así que su suscripción se cancela de inmediato (`POST /v1/billing/subscriptions/{id}/cancel`), Tenshi la olvida y mantiene la prueba hasta su fecha, y reanudar mantiene la prueba pero pide un medio de pago al terminar (PayPal no puede deshacer una cancelación). **El ciclo de prueba del plan de PayPal debe durar lo mismo que `trial_days` del precio**: PayPal cobra cuando termina su propio ciclo. Desde la 2.1 la llamada de suscripción manda la experiencia del comprador en `subscriber.payment_source.paypal.experience_context` (ver [3.4](#34-pausar-terminar-y-cambiar-en-el-proveedor-y-qué-recibe-el-front-end)). Lo que ninguna prueba puede demostrar sin una cuenta del proveedor es lo mismo de arriba: solo el proveedor falso corre de punta a punta.

| Archivo | Qué mirar |
|---------|-----------|
| `test/e2e/Receipts.e2e.test.ts` | un recibo por pago, eventos repetidos, diez pagos a la vez sin huecos, una reversión que devuelve el número, la foto, la nota del reembolso, las rutas y quién puede leerlas, el correo (activo, apagado, fallando), la exportación y el borrado de privacidad |
| `test/unit/ReceiptPdf.test.ts` | el formato del número, el texto del PDF en inglés y español con `ñ` y `¿`, el logo que no se puede leer |
| `test/unit/ReceiptFonts.test.ts` | un recibo en chino y en japonés con una fuente, y qué pasa sin ella |
| `test/e2e/TrialCardMode.e2e.test.ts` | la configuración de la prueba de punta a punta |

### 3.3 La tarjeta guardada y las renovaciones

#### Tilopay: la tarjeta guardada

Tilopay no tiene suscripciones propias que encajen con Tenshi (los planes, los precios, los cupones y las pruebas viven en Tenshi), así que Tenshi usa la **tarjeta guardada** que ofrece Tilopay y la cobra él mismo cada periodo.

1. **Guardar la tarjeta.** La compra de un precio recurrente (o la configuración de una prueba gratis) con `flow: "redirect"` responde un `next_action` de tipo `redirect`: la página de Tilopay donde el cliente escribe la tarjeta (`POST /api/v1/processTokenize`). El número de la tarjeta nunca toca tu servidor. En esa página Tenshi no cobra nada.
2. **Volver.** Tilopay manda al cliente a `PAYMENTS.RETURN_URL` con la consulta `token`, `code` (`1` = guardada), `brand`, `crd` (la tarjeta enmascarada) y `last-digits`. El front end se los devuelve a Tenshi: `POST /me/payments/:id/confirm` con el cuerpo `{ "return": { "token": "...", "code": "1", "brand": "VISA", "crd": "...", "last-digits": "4242" } }` (solo se leen esas llaves; lo demás se descarta). Con la configuración de una prueba (monto `0`) la tarjeta se guarda y no se cobra nada; con un precio, el **primer periodo se cobra ahora** con la tarjeta guardada (`POST /api/v1/processRecurrentPayment`) y la suscripción empieza cuando Tilopay lo aprueba.
3. **Renovar.** Cuando un periodo termina, el job vuelve a cobrar la tarjeta guardada, con las mismas reglas de toda renovación: un rechazo deja la suscripción en `past_due`, los reintentos de `PLANS.RETRY_DAYS` la vuelven a cobrar y los días de gracia (`PLANS.GRACE_DAYS`) la terminan. Una prueba que pidió la tarjeta al inicio se cobra cuando la prueba termina. Lo que cobra una renovación es siempre el mismo número: el precio siguiente (la bajada programada, si hay) menos el cupón menos el crédito (`nextChargeOf`, [Facturación 3.7](billing.md#37-pagar-el-próximo-periodo-y-el-próximo-cobro)); el pago lleva ese precio y plan, `purpose: "renewal"` y el `subscription_id`, y un total de 0 no genera pago (su fila en `subscription_free_charges` responde a una Idempotency-Key repetida, [Facturación 3.7](billing.md#37-pagar-el-próximo-periodo-y-el-próximo-cobro)).
4. **Olvidar la tarjeta.** Cuando la suscripción termina (cancelada al fin del periodo o expirada) y cuando la cuenta se borra por privacidad, Tenshi le pide a Tilopay que quite la tarjeta (`POST /api/v1/user/card-remove`) y olvida su propia copia. Un fallo ahí se registra y nunca detiene el fin de la suscripción ni el borrado.

**Qué se guarda y qué no.** En la suscripción, `payment_method_ref` tiene `<token>|<correo>`: el token que da Tilopay y el correo con que se guardó la tarjeta (Tilopay pide los dos juntos). Nunca el número de la tarjeta; para los recibos y los avisos solo se guardan la **marca y los últimos 4 dígitos**. El token es un dato personal en el sentido de privacidad: se quita con la suscripción y con el borrado (mira [Privacidad](privacy.md)).

**Los 0.10 USD de la validación.** Tilopay puede validar una tarjeta al guardarla cobrando **0.10 USD** y devolviéndolos al instante (lo hace su SDK de navegador `InitTokenize`, y la página alojada también puede). Tenshi no lo decide y no puede apagarlo: es la comprobación de Tilopay de que la tarjeta es real. Avisa a tus clientes si su estado de cuenta muestra un cargo pequeño y su devolución, y pregunta a Tilopay si lo necesitas apagado para tu cuenta de comercio.

**Por qué un cobro nunca se envía dos veces.** La API de cobro de Tilopay **no tiene llave de idempotencia**, así que un reintento después de un timeout podría cobrarle dos veces al cliente. Tenshi marca primero el pago (`pending` pasa a `unknown` y la fila se bloquea), así que dos confirmaciones al mismo tiempo no pueden cobrar las dos, y luego le pregunta a Tilopay. Una respuesta clara (aprobado o rechazado) termina el pago. **Sin respuesta clara** (timeout, error de red, una respuesta que no es la documentada, incluso un HTTP `300` cuyo significado no está publicado) el pago queda `unknown` con la tarjeta guardada a su lado: **nunca se vuelve a enviar**; la conciliación lee la orden con `consult` (por la referencia del pago) y lo termina. Mientras tanto el cliente lo ve como «en verificación».

**En qué confía la configuración de una prueba.** Con un precio, el primer cobro en el servidor es la verdad: un `token` inventado no cobra nada y el pago falla. La configuración de una prueba (monto `0`) no cobra nada, así que toma el `token` que trae el navegador, y la documentación pública de Tilopay no tiene una llamada para revisar un token sin cobrarlo. Quien falsifique el regreso obtiene una prueba con una tarjeta que no sirve: cuando la prueba termina el cobro falla y la suscripción queda `past_due`, igual que una prueba sin tarjeta (`"end"`). No se pierde nada y la prueba sigue siendo una por dueño, pero la promesa de `"start"` («todos en una prueba tienen tarjeta») depende aquí de Tilopay. Las pruebas en sandbox buscan una forma de revisarlo.

*Las preguntas que quedan con el soporte de Tilopay* (no están en su documentación pública, así que el código no se apoya en ellas): el algoritmo de `OrderHash`, el significado de cada `code` de `consult` más allá de `1`, qué significa un HTTP `300` en `processRecurrentPayment`, si la validación de `0.10` se puede apagar, y si un token guardado se puede revisar sin cobrarlo. Están listadas en el encabezado de `TilopayProvider.ts`.

#### Renovación con PayPal: manual o automática

`PAYMENTS.PROVIDERS.PAYPAL.RENEWAL` (en vivo, `"manual"` por defecto) elige cómo se renueva con PayPal un plan **recurrente**.

- **`"manual"`.** PayPal cobra **un pago a la vez** (una orden). Nadie cobra el periodo siguiente: lo paga el cliente, y Tenshi ayuda con el aviso de [Facturación](billing.md#33-las-renovaciones-quién-cobra-y-cómo-lo-sabe-el-dueño) (`PLANS.RENEWAL_NOTICE_DAYS`, el recordatorio del último día, `POST /me/subscription/renew` y los días de gracia). No hace falta ningún plan de PayPal.
- **`"automatic"`.** Un precio recurrente se compra con una **suscripción de PayPal** del plan que creaste en PayPal para ese precio (`PROVIDER_PRICE_IDS.PAYPAL`, `P-...`; un precio sin él responde `400`). PayPal cobra cada periodo solo y le avisa a Tenshi con `PAYMENT.SALE.COMPLETED` (renovada), `BILLING.SUBSCRIPTION.PAYMENT.FAILED` (en mora) y `BILLING.SUBSCRIPTION.CANCELLED`. Cancelar y reanudar llegan a PayPal (mira Facturación).
- **Solo cambia las compras hechas después del cambio.** Una suscripción que ya existe sigue renovándose como estaba: una comprada con `"manual"` sigue pagándose a mano si pasas a `"automatic"`, y al revés. `GET /plans` lo dice por proveedor (`renews_automatically`) y `GET /app/capabilities` como `billing.paypal_renewal`.
- **La trampa del primer cobro.** Una suscripción de PayPal sin prueba cobra en el momento en que se aprueba, y `PAYMENT.SALE.COMPLETED` de ese cobro llega como si fuera una renovación. Tenshi no lo toma como tal: una suscripción activa en la primera mitad de su periodo ignora una venta que puede ser la que la abrió.
- **Un cambio de plan** (`purpose: "change"`) también pasa por el proveedor desde la 2.1: con Tilopay la diferencia se cobra con la tarjeta guardada, con Stripe la suscripción cambia de precio para su próxima factura, y con PayPal «automatic» su suscripción se termina (Tenshi renueva a mano). Ver [3.4](#34-pausar-terminar-y-cambiar-en-el-proveedor-y-qué-recibe-el-front-end).

*¿Cuál elijo?*

| Si... | Elige |
|-------|-------|
| No quieres crear y mantener un plan de PayPal por cada precio | `"manual"` |
| Tus clientes están acostumbrados a pagar cada vez (un enlace, un clic) | `"manual"` |
| Quieres la menor fricción, y renovaciones que nadie tiene que recordar | `"automatic"` |
| Tus precios cambian seguido o usas cupones y créditos en las renovaciones | `"manual"` (el monto de cada cobro es tuyo, no el de un plan) |
| Vendes un plan mensual fijo a un precio fijo | `"automatic"` |

Los dos son estándar de la industria (muchos productos hacen que el cliente pague cada periodo; muchos dejan que el proveedor lo haga). Si no estás seguro, empieza con `"manual"`: no necesita nada en PayPal y puedes cambiar después, solo para las compras nuevas.

Fuentes, leídas el 2026-12-06: la [API de Subscriptions de PayPal](https://developer.paypal.com/docs/api/subscriptions/v1/), los [nombres de eventos de webhook de PayPal](https://developer.paypal.com/api/rest/webhooks/event-names/) y las páginas de Tilopay de la [tarjeta guardada](https://tilopay.com/developers/api/cof/process-tokenize) y del [cobro recurrente](https://tilopay.com/en/developers/api/cof/realizar-cobro).

| Archivo | Qué mirar |
|---------|-----------|
| `test/unit/TilopayProvider.test.ts` | la página de tokenización, el regreso con y sin monto, cobros aprobados, rechazados y perdidos, el cobro de renovación, el borrado de la tarjeta |
| `test/unit/PayPalProvider.test.ts` | `RENEWAL` manual y automático, el id del plan, los eventos de una suscripción |
| `test/e2e/RenewalNotices.e2e.test.ts` | la tarjeta de Tilopay de punta a punta con un stub (guardar, primer cobro, renovación, rechazo, unknown, borrado) y el primer cobro de PayPal |

### 3.4 Pausar, terminar y cambiar en el proveedor, y qué recibe el front end

#### Una suscripción que renueva el proveedor (Stripe, PayPal «automatic»)

Hasta la 2.1, una empresa suspendida detenía los jobs de Tenshi, pero **el proveedor seguía cobrando**. Ahora Tenshi avisa al proveedor (después del commit, nunca dentro de la transacción; los métodos opcionales `pauseRecurring`, `resumeRecurring` y `changeRecurringPlan` del adaptador):

| Cuándo | Stripe | PayPal | Tilopay (Tenshi cobra la tarjeta guardada) |
|--------|--------|--------|--------------------------------------------|
| **Suspender una empresa** | `pause_collection[behavior]=void`: no se cobra ni se paga ninguna factura | `POST /v1/billing/subscriptions/{id}/suspend` | nada que llamar: los jobs de Tenshi están pausados (`paused_at`) |
| **Reactivar** | se quita la pausa y el próximo cobro pasa al **nuevo fin del periodo** que calculó Tenshi (`trial_end` con `proration_behavior=none`) | la suscripción se **termina** en PayPal y Tenshi renueva a mano (el aviso para pagar): el `activate` de PayPal no tiene fecha, cobraría en su fecha vieja, por días que Tenshi devolvió | los jobs corren de nuevo con el nuevo fin del periodo |
| **Cerrar una empresa ya** | la suscripción se cancela de inmediato | se cancela de inmediato | la tarjeta se borra cuando termina la suscripción |
| **Cerrar, programado** | `cancel_at_period_end`: no se cobra nada más | se cancela de inmediato (no tiene cancelar al fin del periodo); el acceso sigue hasta que termina el periodo | igual que cualquier cancelación |
| **Subir de plan (diferencia pagada)** | Tenshi cobra la diferencia como un pago y luego el ítem de Stripe se **cambia de precio** ahí mismo (`items[0][price]` con `proration_behavior=none`): no se cobra nada más ahora y la próxima factura es el precio nuevo. La subida empieza un periodo nuevo en Tenshi (ya cobrado), así que el próximo cobro también pasa a **su fin** (`trial_end`, como al reactivar): Stripe nunca vuelve a cobrar esos días | la diferencia se paga como un pago y la suscripción de PayPal se **termina** (cobraría el precio viejo); Tenshi renueva a mano | la diferencia se **cobra con la tarjeta guardada** (`chargeRecurring`) con las reglas de cualquier cobro: sin respuesta clara el pago queda `unknown` y **nunca se manda dos veces** |
| **Bajar de plan (al fin del periodo)** | se cambia de precio igual al programarlo: la próxima factura es el precio menor. **Deshacer** la bajada lo devuelve al precio de antes | la suscripción de PayPal se **termina** y Tenshi renueva a mano con el precio menor | nada que llamar: la renovación cobra el precio nuevo |
| **Otro intervalo** (mensual ↔ anual) | la suscripción de Stripe se **termina** y Tenshi renueva a mano: Stripe reinicia la fecha de cobro y factura todo el precio nuevo de una vez cuando cambia el intervalo, incluso con `proration_behavior=none`, y eso cobraría dos veces | se termina (como cualquier cambio) | como cualquier cambio |

- **Por qué PayPal se termina y no se revisa.** El `revise` de PayPal necesita que el comprador lo apruebe en una página de PayPal. Un comprador que nunca aprueba se queda en el plan **viejo**, así que PayPal cobraría el precio viejo: más de lo que el cliente eligió tras una bajada. Tampoco puede cobrar la diferencia de una subida ni mover una fecha. Terminarla nunca puede cobrar un monto equivocado; el costo es que el cliente paga cada periodo con el aviso (un clic) en vez de automático.
- **Stripe sin un precio de Stripe** para el precio nuevo de Tenshi (`provider_price_ids.STRIPE` vacío), o una suscripción cuyo ítem no se puede leer: también se termina, por la misma razón.
- **Si el proveedor falla** durante un cambio, el cambio igual ocurre en Tenshi y la suscripción del proveedor se **termina** en su lugar, así nunca cobra un precio que el cliente no eligió (el fallo va al log). Desde la 2.1 el fin se escribe junto con el cambio y el job lo vuelve a pedir hasta que el proveedor lo confirme: [Cobros 3.15](billing.md#315-el-dinero-cuadra-siempre).

- **Un fallo del proveedor nunca bloquea a la empresa.** Suspender, reactivar y cerrar terminan en Tenshi; el fallo va al log y el job reintenta (`subscriptions.provider_paused_at` dice lo que el proveedor ya hizo, así una corrida solo hace lo que falta y una segunda no hace nada).
- **Un proveedor sin `pauseRecurring`** (o sin cualquier capacidad) se **termina** y Tenshi renueva a mano; si la empresa no tiene tarjeta guardada, el aviso para pagar la pide.
- **Auditoría y evento**: cada llamada que cambia al proveedor es el evento `subscription.provider_changed` (`provider`, `action` = `paused` | `resumed` | `ended`, `providerSubscriptionId`, `nextBillingAt`), auditado.
- Migración `ProviderPause` (`subscriptions.provider_paused_at`). Ver la [ADR 0027](../adr/0027-pause-and-end-subscriptions-at-the-provider.md).

*¿Cuál elijo?*

| Si... | Elige |
|-------|-------|
| Suspendes empresas seguido (contracargos, abuso) y quieres que el proveedor se detenga de inmediato | Stripe (pausa y reanuda **con fecha**) |
| Usas PayPal «automatic» y una empresa se reactiva o cambia de plan | acepta que PayPal se termina y el cliente paga el siguiente periodo a mano; la otra opción es cobrar días que el cliente no tuvo, o un precio que no eligió |
| Tus clientes cambian de plan seguido y quieres que la renovación siga automática | Stripe con un precio de Stripe para cada precio de Tenshi (`provider_price_ids.STRIPE`), y el mismo intervalo a los dos lados del cambio |
| Quieres el menor trabajo alrededor de las suspensiones | Tilopay o PayPal `"manual"` (Tenshi cobra, así que una pausa es solo de Tenshi) |

Pausar una suscripción en el proveedor es **estándar** (Stripe documenta `pause_collection` justo para esto). Mover el próximo cobro con `trial_end` es la forma que documenta Stripe para cambiar la fecha sin prorrateo; PayPal no tiene un equivalente, por eso se termina. Cambiar el precio del ítem con `proration_behavior=none` es como Stripe documenta un cambio de precio sin cobro ahora ([cambiar el precio](https://docs.stripe.com/billing/subscriptions/change-price), leído el 2026-12-07).

#### La marca y los 4 últimos dígitos, y la billetera

`GET /me/subscription` muestra `subscription.payment_method`: `{ type, brand, last4 }`. Stripe lo dice en el método de pago del intent o de la sesión (`card.brand`, `card.last4`, pedido con `expand`) y en el webhook; PayPal en `payment_source.card` (`brand`, `last_digits`) o, en una suscripción, en el suscriptor. Con la **billetera de PayPal** no hay tarjeta: `type: "wallet"`, `brand: "paypal"`, `last4: null`. `type` es nuevo y opcional (`"card"` si falta); `last4` ahora puede ser `null`, así que un front end no debe imprimir `•••• null`: con una billetera muestra solo la marca. Solo se guardan la marca y los 4 últimos dígitos, como antes.

#### Qué recibe el front end (llaves públicas y `next_action`)

`GET /plans` trae, para cada proveedor habilitado, `public_config`: los valores que el front end necesita para abrir el widget del proveedor, y solo valores que el proveedor documenta como públicos (nunca un secreto; una prueba falla si una llave secreta aparece en esa respuesta).

| Proveedor | `public_config` | `next_action` de cada flujo |
|-----------|-----------------|-----------------------------|
| Stripe | `{ publishable_key }` (`PAYMENTS.PROVIDERS.STRIPE.PUBLISHABLE_KEY`) | `embedded`: `client_secret` y `publishable_key` para el Payment Element; `authenticate` (3-D Secure del flujo directo): `client_secret` para `stripe.handleNextAction` y `url` de respaldo; `redirect`: la `url` de Checkout |
| PayPal | `{ client_id }` | `redirect`: `url` (la página de aprobación) y además `provider`, `order_id` o `subscription_id`, para los botones de PayPal |
| Tilopay | `null` (su token del SDK viene en el pago) | `embedded`: `sdk_token` y `expires_in`; `redirect`: la `url` de la página (guarda la tarjeta; ver 3.3) |

Cuando un proveedor no tiene valor público, `public_config` es `null`. El contrato (`openapi.json`) lo dice.

#### Lo que Tenshi comprueba en PayPal y Tilopay

- **`application_context`** de la creación de una suscripción está marcado obsoleto en el esquema de PayPal (leído el 2026-12-07, [esquema de la API de Subscriptions](https://developer.paypal.com/docs/api/subscriptions/v1/)); el adaptador manda en su lugar `subscriber.payment_source.paypal.experience_context`. **El sandbox de la 2c debe confirmarlo** (la página de PayPal nombra el campo, pero aquí no hay una cuenta detrás).
- **El ciclo de prueba del plan de PayPal debe durar lo mismo que `trial_days` del precio.** PayPal cobra cuando termina su propio ciclo, así que un plan con otra duración cobra en otra fecha. El adaptador lee el plan (`GET /v1/billing/plans/{id}`) al crear una suscripción con prueba y responde `400` con el código `plan_trial_mismatch` en vez de crearla, y `npm run tenshi config check -- --online` lee cada plan de un precio con prueba y lista los que difieren (necesita las llaves y la base de datos).
- **Tilopay: un token no se puede comprobar sin cobrar.** El OpenAPI público de Tilopay (leído el 2026-12-07) tiene `processTokenize` y `user/card-remove` para las tarjetas guardadas, `processRecurrentPayment` para cobrar y `consult` para leer un pedido; ninguno lee un token sin cobrar. Por eso la prueba con tarjeta al inicio (`PLANS.TRIAL_PAYMENT_METHOD = "start"`) sigue confiando en el regreso del navegador; `config check` ahora **avisa** cuando Tilopay está habilitado y el modo es `"start"`. Qué preguntar al soporte de Tilopay: si un token se puede validar sin cobrar, el algoritmo de `OrderHash`, qué significa un HTTP `300` en `processRecurrentPayment` y si la validación de USD 0.10 se puede apagar.

#### Probar los pagos sin llaves (el checkout del proveedor falso)

El proveedor falso (`PAYMENTS.PROVIDERS.FAKE.ENABLED`, solo desarrollo y pruebas) tiene su propia página de pago, servida por el mismo backend, como la tienen el modo de prueba de Stripe y el sandbox de PayPal. Con ella ves los flujos `redirect`, `embedded` y 3-D Secure de punta a punta, sin cuenta ni llave. Cada página dice **Test provider: no real money moves** y muestra el monto y la referencia (sin datos personales).

| Flujo | Página (`CHECKOUT_URL` vacío = `COMPANY.BACKEND_HOST` + `/payments/fake/checkout`) | Botones |
|-------|------|---------|
| `redirect` | `GET /payments/fake/checkout?payment=<id>&reference=<ref>` (la `next_action.url`) | Pagar y guardar la tarjeta; Pagar una vez, sin guardar la tarjeta; Rechazar la tarjeta; Cancelar y volver |
| `embedded` | `GET /payments/fake/checkout/embedded?payment=<id>` (la `iframe_url`) | los mismos cuatro |
| directo con 3-D Secure (`fake_tok_3ds`) | `GET /payments/fake/checkout/3ds?payment=<id>` (la `next_action.url`) | Aprobar, Rechazar |
| `manual` | sin página: un admin aprueba el comprobante | |

La página sale en el idioma de quien paga (el de su cuenta, no el del navegador) y dice arriba que es una prueba y que no se mueve dinero.

Qué deja cada botón:

- **Pagar y guardar la tarjeta:** el webhook `payment.succeeded` con `payment_method_ref`, `card_brand` y `card_last4`. El pago queda pagado y la suscripción empieza **con tarjeta guardada** (visa 4242): las renovaciones las cobra solo.
- **Pagar una vez:** el mismo webhook sin método. La suscripción empieza **sin método guardado** y se paga a mano cada periodo: `GET /me/subscription` dice `has_saved_payment_method: false` y `renews_automatically: false`, y la web ofrece «Pagar el próximo periodo» (`POST /me/subscription/renew`), que vuelve a abrir esta misma página.
- **Rechazar la tarjeta** (y **Rechazar** en la pantalla de 3-D Secure): `payment.failed`, con `card_declined` (`authentication_failed`). No empieza ninguna suscripción.
- **Aprobar** (3-D Secure): como «Pagar y guardar la tarjeta».
- **Cancelar y volver:** no envía nada (un checkout real tampoco avisa) y va a `PAYMENTS.CANCEL_URL`; el pago sigue `pending` hasta que vence.

Cómo funciona: un botón es un `POST /payments/fake/checkout/<id>/<result>` (`pay_save`, `pay_once`, `decline`, `cancel`, `approve`, `fail`). El servidor arma el evento, **lo firma con `PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET`** y lo entrega al mismo código que `POST /payments/webhooks/fake` (firma, evento guardado una vez, cola, suscripción): no hay atajo, así que lo que ves es lo que hace un webhook real. El id del evento es uno por pago, así que un segundo clic es un duplicado y un pago que ya no espera se muestra como cerrado (el botón responde `409`). Tras `redirect` y 3-D Secure el navegador va a `PAYMENTS.RETURN_URL?payment=<referencia>` (`303`); la página `embedded` muestra «Payment sent» y avisa a la página que la enmarcó con `postMessage({ type: "tenshi:fake-payment", payment, status })`, **solo al origen de `COMPANY.FRONT_END_HOST`**, nunca a `*`. Con un `return_host` que vale, las tres van al dominio de la empresa; la página vuelve a comprobar ese dominio al tocar el botón, así que uno que dejó de funcionar mientras tanto vuelve al dominio principal.

Seguridad: las páginas son públicas (las abre un navegador) pero solo existen con el proveedor falso encendido (`404` si no; la guardia de producción lo rechaza); el id de un pago pendiente del proveedor falso es la única llave; los botones llevan un token de la página (un HMAC del pago con el secreto del webhook) y un `POST` sin él, o con el token de otro pago, da `403`. Solo la página `embedded` se puede enmarcar, y solo desde `SERVER.CORS.ALLOWED_ORIGINS` (`frame-ancestors`); las otras conservan las cabeceras de Helmet. Son páginas para un navegador, no API: salen en el contrato con respuesta `string`, como `/docs`.

**¿Cuál elijo?**

| Quieres... | Usa |
|------------|-----|
| probar tus pantallas, la página de regreso y «Pagar el próximo periodo» sin configurar nada, o correr las pruebas en un CI | el **proveedor falso** y su checkout |
| ver la página real del proveedor, su desafío real de 3-D Secure, sus webhooks reales y sus comisiones | el **sandbox** de Stripe, PayPal o Tilopay (abajo) |
| asegurarte de que las llaves, el secreto del webhook y la URL pública del servidor de producción funcionan | primero el sandbox, luego un pago real pequeño |

#### Probarlo contra los proveedores reales

Las pruebas unitarias usan dobles de `fetch`. Para correr el sandbox real de un proveedor con tus propias llaves de prueba (apagado por defecto): [Probar los proveedores de pago contra su sandbox](../PAYMENTS-SANDBOX.md) (`npm run test:sandbox -- --provider=stripe`).

Fuentes, leídas el 2026-12-07: Stripe [pausar el cobro](https://docs.stripe.com/billing/subscriptions/pause-payment), [actualizar una suscripción](https://docs.stripe.com/api/subscriptions/update) y [expandir objetos](https://docs.stripe.com/api/expanding_objects); PayPal [API de Subscriptions](https://developer.paypal.com/docs/api/subscriptions/v1/) (suspend, activate, cancel, revise, plans) y [API de Orders](https://developer.paypal.com/docs/api/orders/v2/) (`payment_source`); Tilopay [OpenAPI](https://tilopay.com/developers/openapi.json).

| Archivo | Mira |
|---------|------|
| `test/unit/ProviderRecurring.test.ts` | la pausa y la reanudación de Stripe, el cambio de precio de Stripe (mismo intervalo) o su fin (otro intervalo, sin precio), suspender y terminar de PayPal, la tarjeta y la billetera, los valores públicos, el ciclo de prueba |
| `test/e2e/ProviderRecurring.e2e.test.ts` | suspender, reactivar y cerrar una empresa con una suscripción que renueva el proveedor (dobles), un proveedor que falla, un proveedor sin pausa |
| `test/e2e/ProviderChange.e2e.test.ts` | el cambio de plan con Tilopay (tarjeta guardada, una tarjeta rechazada) y PayPal (subida y bajada), la tarjeta de Stripe y la billetera de PayPal en `GET /me/subscription`, y ningún secreto en `GET /plans` |
| `test/e2e/FakeCheckout.e2e.test.ts` | el checkout del proveedor falso: los cuatro botones de `redirect`, «Pay once» y luego «Pagar el próximo periodo», 3-D Secure, el token, un pago que ya no espera, el proveedor apagado, `frame-ancestors` |
| `test/sandbox/Provider.sandbox.test.ts` | el sandbox real de un proveedor (apagado por defecto) |

### 3.5 Precios por asiento en cada proveedor

Un precio puede ser por asiento: la empresa compra 5 y paga `monto × 5` ([facturación 3.12](billing.md#312-cobro-por-asiento)). `payments.amount` es siempre el **total**, y `payments.quantity` dice cuántos asientos pagó o, en un cambio, los que tiene la empresa después (`null` cuando el precio no es por asiento; migración `PaymentSeats`). El total sale de una sola función, `periodTotal`, así que ningún adaptador multiplica por su cuenta.

| Proveedor | Una compra o una renovación | Qué configuras en el proveedor | Un cambio de asientos |
|---|---|---|---|
| **Stripe** (su suscripción) | Los asientos van como `quantity` de la línea, y Stripe cobra su precio × los asientos en cada periodo | El precio de Stripe cuesta **un asiento** (por unidad, el normal) | Tenshi cobra los asientos agregados por el tiempo que queda y luego actualiza solo la cantidad del ítem (`items[0][quantity]`, `proration_behavior=none`): Stripe no lo prorratea otra vez, su fecha de cobro no se mueve y su próxima renovación cobra el total nuevo |
| **PayPal** `"automatic"` | Los asientos van como `quantity` de la suscripción | El plan de PayPal cuesta **un asiento** y se crea con `quantity_supported: true` (por defecto PayPal pone `false`). Sin eso la compra responde `400` antes de crear nada, y `npm run tenshi config check -- --online` nombra el plan | La suscripción de PayPal se **termina** y Tenshi renueva a mano, como en cualquier cambio (3.4) |
| **PayPal** `"manual"`, **manual o transferencia**, **falso** | Un pago por el total | Nada | Un pago por los asientos agregados |
| **Tilopay** | Tenshi cobra el total a la tarjeta guardada (su API recibe el monto, no tiene un campo de cantidad) | Nada | Los asientos agregados se cobran a la tarjeta guardada |

**Cobros de unos centavos.** Agregar un asiento el último día cuesta unos centavos, y los proveedores los rechazan: Stripe publica un [mínimo por moneda](https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts) (0.50 USD, 10 MXN, 2.50 DKK...). Por debajo de `PLANS.MIN_PRORATED_CHARGE` ([CONFIGURATION](../CONFIGURATION.md)) Tenshi no cobra nada y el cambio se aplica al momento. Los montos que trae son los de Stripe donde pasan de 0.50; súbelos si tu proveedor pide más.

**Con un cupón, un crédito o un cambio prorrateado el proveedor no abre una suscripción.** Una suscripción de Stripe o de PayPal siempre cobra el precio de **su** plan, así que solo se abre cuando el cobro es exactamente el total completo. Si no, el cliente paga una vez lo que dijo la cotización y Tenshi renueva. Antes de la 2.1 una compra con cupón abría la suscripción igual, así que el proveedor cobraba más de lo que decía la cotización, o el pago terminaba en `amount_mismatch`. La misma regla cubre lo que pasa **después**: un cupón canjeado mientras el proveedor lleva la suscripción (también en una prueba gratis), o un crédito, termina la suscripción en el proveedor, y una prueba gratis que empieza con un cupón no se le entrega ([facturación 3](billing.md)). El costo de la regla: ese cliente paga los siguientes periodos con el aviso (un clic) en vez de automático.

*¿Cuál elijo?*

| Si... | Elige |
|-------|-------|
| Tus equipos cambian de tamaño seguido y quieres renovaciones automáticas | Stripe (cambia la cantidad ahí mismo) o Tilopay (Tenshi cobra el total que corresponde) |
| Ya usas PayPal `"automatic"` | Déjalo para equipos que cambian poco; si cambian seguido, `"manual"` evita una suscripción que termina en el primer cambio |

Mandar los asientos como la cantidad de la suscripción es la forma **estándar**: Stripe la documenta para [licencias por asiento](https://docs.stripe.com/billing/subscriptions/quantities) y PayPal como la [cantidad de una suscripción](https://developer.paypal.com/docs/subscriptions/customize/change-quantity/). Fuentes, leídas el 2026-12-09: esas dos, Stripe [actualizar una suscripción](https://docs.stripe.com/api/subscriptions/update), [ciclo de cobro](https://docs.stripe.com/billing/subscriptions/billing-cycle) y [monedas](https://docs.stripe.com/currencies), la [API de Subscriptions](https://developer.paypal.com/docs/api/subscriptions/v1/) de PayPal y el [cobro recurrente](https://tilopay.com/en/developers/api/cof/realizar-cobro) de Tilopay.

| Archivo | Mira |
|---------|------|
| `test/unit/ProviderRecurring.test.ts` | la cantidad en Stripe y en PayPal, el plan sin `quantity_supported`, un cambio de asientos sin un segundo prorrateo |
| `test/e2e/ProviderChange.e2e.test.ts` | PayPal al precio completo abre su suscripción; con un cupón es un solo pago de lo que se cotizó; una prueba gratis con cupón, y un cupón canjeado después, con Stripe y PayPal |
| `test/e2e/SeatBilling.e2e.test.ts` | más asientos en una suscripción que renueva Stripe: allá solo cambia la cantidad |

### 3.6 Métodos de pago guardados: principal y respaldo

Quien paga (la persona en modo single, el dueño o quien tenga `organization.billing` en una empresa) guarda sus tarjetas en `GET /me/payment_methods`: una **principal**, que paga las renovaciones, y como mucho una de **respaldo**, que paga cuando la principal es rechazada. Es lo que muestran Stripe, Shopify o Notion en "Métodos de pago", y las reglas son las mismas.

```json
{ "methods": [
    { "id": 14, "provider": "stripe", "type": "card", "brand": "visa", "last4": "4242", "exp_month": 12, "exp_year": 2030, "wallet": null,
      "role": "principal", "expired": false, "expires_soon": false, "created_date": "2026-12-01T15:02:11.000Z" },
    { "id": 15, "provider": "stripe", "type": "wallet", "brand": "mastercard", "last4": "4444", "exp_month": 1, "exp_year": 2027, "wallet": "apple_pay",
      "role": "backup", "expired": false, "expires_soon": true, "created_date": "2026-12-03T09:40:00.000Z" } ],
  "providers": ["stripe"], "renews_automatically": true, "renewal_provider": "stripe" }
```

| Ruta | Qué hace |
|---|---|
| `GET /me/payment_methods` | Los métodos activos (primero la principal, luego la de respaldo, luego la más nueva), `providers` (dónde se puede agregar una tarjeta ahora), `renews_automatically` y `renewal_provider` (quién cobra el próximo periodo; `null` cuando nada se renueva solo). |
| `POST /me/payment_methods { provider, return_host? }` | Empieza a agregar uno. `Idempotency-Key` obligatoria. No se guarda ni se cobra nada hasta confirmarlo: responde `{ id, next_action }`. Stripe: `next_action.type` `"embedded"` con el `client_secret` de un SetupIntent y la llave publicable (el Payment Element lo confirma en la página). Tilopay y el proveedor fake: `"redirect"` con `url`; la página del proveedor devuelve a la persona a la web en `/billing/payment-methods?added={id}` (`PAYMENTS.METHODS_RETURN_URL`, o el origen de `PAYMENTS.RETURN_URL`; el dominio propio de la empresa cuando la petición manda `return_host`, como el checkout). |
| `POST /me/payment_methods/{id}/confirm { return? }` | Le pregunta al proveedor y lo guarda: responde el método. Se puede llamar otra vez (responde el mismo método). `409` `pending` (la persona no terminó) o `setup_failed` (el proveedor no lo guardó: la fila ya no está, empieza de nuevo). `return` lleva la query de la página de regreso (`code`/`token` de Tilopay). |
| `PATCH /me/payment_methods/{id} { role }` | `"principal"`, `"backup"` o `null` (una tarjeta guardada sin papel). Responde `{ methods, ... }`. |
| `DELETE /me/payment_methods/{id}` | Lo quita aquí y en el proveedor. Responde `200` con la lista (el sobre de toda respuesta de Tenshi). |

**Las reglas.**

- Una tarjeta solo se agrega a través del proveedor (su página o su Element): ningún número de tarjeta llega a Tenshi. Las tarjetas no se editan: para cambiar el vencimiento, agrega la tarjeta nueva y quita la vieja, como pide Stripe.
- **La misma tarjeta dos veces es un solo método.** Cuando el proveedor responde una tarjeta que el pagador ya tiene (el mismo id en el proveedor), la fila nueva se cierra y `confirm` responde el método guardado: su `id` no es el que se confirmó, y la web dice «Esa tarjeta ya estaba guardada».
- **Lo que la pantalla muestra de una tarjeta:** la marca, los últimos 4 dígitos, el vencimiento y la billetera, como los dice el proveedor. El token (el id de la tarjeta en el proveedor) nunca sale del backend: ningún pagador lo necesita y ningún SaaS grande lo muestra. Un método guardado solo con su id (la tarjeta de un pago anterior a 2.1) se lee una vez en su proveedor al listarlo (`describeSavedMethod`: Stripe `GET /v1/payment_methods/{id}`) y se guarda su tarjeta; si el proveedor no puede leerlo, queda como está y la web lo llama «Tarjeta guardada».
- **El proveedor de prueba** devuelve a la persona con una de cinco tarjetas de prueba de Stripe, por turno según el id del método nuevo (Visa 4242, Mastercard 4444, American Express 0005, Google Pay Visa 1881, Apple Pay Mastercard 3222): una demo muestra otra tarjeta cada vez, y la sexta vuelve a ser la primera (ya guardada). Cada tarjeta es su propia referencia (`fake_tok_success.<marca>.<últimos 4>[.<billetera>]`; la Visa 4242 conserva `fake_tok_success`), y las renovaciones la cobran.
- El primer método es el principal. Una tarjeta que guardó un checkout (Tilopay, el proveedor fake) también pasa a ser la principal. Con **Stripe**, la tarjeta que un Checkout deja a la suscripción que abre (su `default_payment_method`), y la tarjeta con que se cobra una renovación, también quedan como métodos guardados: la principal solo cuando el dueño no tiene una, y nunca dos veces (la clave es el id de la tarjeta en Stripe).
- Cualquier método puede ser el principal; el que era principal queda como tarjeta guardada sin papel. Solo un método que no es el principal puede ser el de respaldo, y hay uno solo (elegir otro lo reemplaza).
- La principal no se puede quitar mientras una renovación depende de ella (`409` `principal_in_use`: haz principal a otra antes), y el último método no se puede quitar mientras el plan se renueva solo (`409` `last_method_in_use`: cancela la renovación o agrega otro). Pedir respaldo para la principal responde `409` `is_principal`.
- `expired` y `expires_soon` (30 días o menos) se calculan de `exp_month`/`exp_year`. `GET /me/subscription` muestra la principal en `payment_method` (con `wallet` y `expired`) cuando es del proveedor de la suscripción.
- PayPal y los pagos manuales no tienen métodos guardados: no salen en `providers`.

**La empresa cambia de manos: la tarjeta de quien se va deja de pagar.** Un dueño nuevo (`POST /organization_member/{id}/transfer_ownership`), o una agencia que entrega un espacio (`POST /organization/clients/{id}/transfer`), cambia quién paga en la misma transacción: un traspaso que se rechaza no cambia nada.

- Las tarjetas de quien se va se quitan, también la que se estaba guardando, y su proveedor las olvida. Quien se va es el dueño anterior; en un espacio, toda la gente de la agencia.
- **El plan sigue hasta el día que está pagado.** El próximo periodo no se le cobra a nadie: el plan espera al dueño nuevo, con los recordatorios de cualquier plan que se paga a mano. Una renovación que Stripe o PayPal hacían con la cuenta de quien se fue se termina allá; si el proveedor no responde, la tarea de cobros se lo vuelve a pedir.
- Una tarjeta que el dueño nuevo ya había guardado en la empresa pasa a ser la principal, y el plan se renueva con ella.
- La tarjeta de otra persona que maneja los cobros se queda, con su papel.
- La compra automática de créditos de IA se apaga cuando le cobraba a esa tarjeta ([créditos](credits.md)).
- **Qué hace el dueño nuevo.** Con un proveedor que cobra Tenshi (Tilopay), le basta guardar su tarjeta: el plan se renueva con ella. Con Stripe, PayPal o una transferencia, paga el próximo periodo en la página de cobros antes del último día, y Stripe o PayPal vuelven a renovarlo solos. El aviso le pide una cosa o la otra.
- Lo lee en `ORGANIZATION_OWNER_NOW`, con el último día y el botón a la página de cobros; el anterior, en `ORGANIZATION_OWNER_BEFORE`.

> **Ejemplo.** Una panadería paga un plan mensual con la tarjeta de Ana (Tilopay), y el periodo termina el 30. El 12, Ana le traspasa la empresa a Luis. La tarjeta de Ana se quita ese mismo día. Luis lee «El plan sigue hasta el 30: agrega tu tarjeta para que se renueve, o paga antes de ese día». Agrega su tarjeta el 20, y el 30 se le cobra a ella.
>
> *¿Ana quiere seguir pagando?* Puede: si se queda en la empresa con un rol que maneja los cobros, agrega su tarjeta otra vez en Métodos de pago.

**La renovación cae en el respaldo.** Cuando Tenshi cobra una renovación (Tilopay, el proveedor fake) y la principal es rechazada, cobra la de respaldo **una vez**, con su propia llave de idempotencia. Si el respaldo paga, el periodo se renueva, el pago dice `paid_with_backup` en su metadata, se publica `payment_method.backup_charged` y quien paga recibe un aviso en su idioma: la principal fue rechazada y pagó la de respaldo. Si el respaldo también es rechazado, los reintentos siguen como siempre. Cuando **Stripe** renueva (su suscripción), hacer principal un método lo pone como `default_payment_method` de la suscripción; cuando Stripe avisa `invoice.payment_failed`, Tenshi paga esa factura con el respaldo una vez (`POST /v1/invoices/{id}/pay`), y el aviso es el mismo.

**Auditoría y privacidad.** Agregar, quitar y cada cambio de papel quedan auditados (`payment_method.added`, `payment_method.removed`, `payment_method.role_changed`, `payment_method.backup_charged`). La exportación de privacidad lista los métodos (marca, últimos 4, vencimiento, papel: nunca un token), y el borrado quita los métodos de una persona en el proveedor y los limpia aquí. La migración `PaymentMethods` crea la tabla y registra como principal la tarjeta de cada suscripción que tiene una (no borra nada).

*¿Cuál elijo?*

| Si... | Haz |
|-------|------|
| Vendes planes que se renuevan solos y tus clientes cambian de tarjeta | Muestra "Métodos de pago" y pide un respaldo: una tarjeta rechazada ya no detiene el plan |
| Solo vendes paquetes sueltos | Nada: el historial de créditos ya muestra qué tarjeta pagó cada uno |
| Tu proveedor es PayPal o transferencia | Nada: no hay tarjetas guardadas (`billing.payment_methods` es `false`) |

### 3.7 Apple Pay y Google Pay con Stripe

Apple Pay y Google Pay son **tarjetas** en Stripe: el Payment Element y el Express Checkout Element los muestran cuando el navegador los tiene, y el pago llega como cualquier tarjeta con `card.wallet.type`. Tenshi lo guarda: `wallet` es `"apple_pay"` o `"google_pay"` en los métodos guardados y en `GET /me/subscription`, y `type` es `"wallet"`. Nada más cambia: las renovaciones lo cobran como una tarjeta.

`GET /app/capabilities` dice qué puede ofrecer la web: `billing.wallets` es `["apple_pay", "google_pay"]` mientras Stripe está encendido y `PAYMENTS.PROVIDERS.STRIPE.WALLETS` es `true` (el valor por defecto), `[]` si no; `billing.payment_methods` dice si se pueden agregar métodos guardados.

**Lo que configuras, una vez.**

1. **En el panel de Stripe**, Settings, Payment methods: enciende Apple Pay y Google Pay (vienen encendidos en las cuentas nuevas).
2. **Registra cada dominio** donde corre la web: `npm run tenshi -- payments stripe-domain app.ejemplo.com` (llama a `POST /v1/payment_method_domains` e imprime el estado de cada billetera; sin base de datos). El dominio propio de una empresa se registra solo cuando queda verificado y abre la app; si Stripe lo rechaza, el log de errores lo dice y el comando lo hace a mano.
3. **HTTPS.** Las billeteras solo aparecen en una página servida por HTTPS (un certificado válido). Apple Pay además pide Safari, o un navegador con Apple Pay configurado, y una tarjeta en la Wallet.

**Probarlos en tu máquina.** `http://localhost` no alcanza para Apple Pay. Usa un túnel con HTTPS (por ejemplo `ngrok http <puerto de la web>`), registra ese host con el comando y ábrelo: en **Chrome** con una tarjeta guardada en Google Pay, el botón de Google Pay aparece con las llaves de prueba; en **Safari** en un Mac o iPhone con una tarjeta en Wallet, aparece Apple Pay (con las llaves de prueba Stripe nunca cobra la tarjeta real). El proveedor fake no tiene billeteras.

*¿Cuál elijo?*

| Si... | Elige |
|-------|------|
| La mayoría de tus clientes paga desde el teléfono | Deja `WALLETS` encendido y registra cada dominio: un toque en vez de escribir una tarjeta |
| Tu web corre en un dominio que no puedes registrar en Stripe | Pon `PAYMENTS.PROVIDERS.STRIPE.WALLETS` en `false`: la web deja de ofrecerlos y queda el formulario de tarjeta |

Ofrecer las billeteras con el Payment Element y registrar el dominio es la forma **estándar** de Stripe. Fuentes, leídas el 2026-12-12: Stripe [payment method domains](https://docs.stripe.com/payments/payment-methods/pmd-registration), [Apple Pay](https://docs.stripe.com/apple-pay), [Google Pay](https://docs.stripe.com/google-pay), [SetupIntents](https://docs.stripe.com/api/setup_intents) y [pagar una factura](https://docs.stripe.com/api/invoices/pay).

| Archivo | Busca |
|---------|-------|
| `test/e2e/PaymentMethods.e2e.test.ts` | agregar con el proveedor fake, el primero principal, el respaldo, los `409`, quitar, la renovación pagada por el respaldo y su aviso, el historial de créditos con su pago |
| `test/unit/PaymentMethods.test.ts` | `expired` y `expires_soon`, la billetera de una tarjeta de Stripe, el dominio del comando, la dirección de regreso |

## 4. Por qué se hizo así

- **Idempotency-Key es obligatoria, no opcional.** Con una llave opcional, un cliente que la olvida recibe una llave al azar, y la "protección" no hace nada justo cuando se necesita (un reintento después de un timeout). Hacerla obligatoria convierte un doble cobro silencioso en un `400` ruidoso durante el desarrollo. Costo: todo cliente debe enviar una llave. Mira el [ADR 0005](../adr/0005-mandatory-idempotency-key.md) y el [glosario](../GLOSSARY.md#idempotency).
- **Un estado `unknown`, no solo `failed`.** El diseño tentador es "si el proveedor no responde, márcalo como fallido y deja que el usuario lo intente de nuevo". Eso cobra dos veces cuando el proveedor sí cobró. `unknown` significa "no lo toques hasta que sepamos" y bloquea nuevos pagos de ese usuario. Costo: más estados, un trabajo y un camino para el admin. Mira el [ADR 0004](../adr/0004-unknown-payment-state.md).
- **Guardar primero, llamar después.** La fila del pago existe (con la llave única) **antes** de llamar al proveedor. Así un fallo después del cobro igual deja una fila que conciliar, y dos peticiones idénticas concurrentes chocan en el índice único en vez de llamar las dos al proveedor.
- **Al proveedor se le llama después del commit** (reembolsos). Una llamada HTTP larga dentro de una transacción mantendría bloqueos de la base de datos; llamar después del commit los mantiene cortos. La máquina de estados más el monto reservado protegen el momento intermedio.
- **Una sola máquina de estados.** Un webhook, la conciliación y un admin podrían fijar cada uno un estado por su cuenta; tres copias de las reglas se irían desalineando. Una sola función rechaza lo que no encaja.
- **Adapter + Factory** mantiene los proveedores reemplazables y el núcleo probable con el proveedor falso; agregar PayPal no tocó `PaymentService`. Descartado: ramas `if (provider === "stripe")` por todas partes.
- **Los webhooks se guardan y los procesa la cola.** Un manejador lento hace que el proveedor reintente y duplique eventos; guardar primero con una llave única vuelve inofensivo el duplicado y rápida la respuesta.

## 5. Qué protege

- **Doble cobro**: llaves de idempotencia únicas para pagos y reembolsos, un hash de la petición que atrapa "misma llave, otra petición", y el bloqueo mientras un pago está `unknown`. Las pruebas envían 10 peticiones idénticas en el mismo instante y obtienen 1 pago, 1 reembolso.
- **Doble reembolso**: el reembolso se calcula con el pago bloqueado y cuenta los reembolsos pendientes y `unknown`. Diez reembolsos completos con diez llaves distintas a la vez dan uno.
- **Manipulación del precio**: el monto se lee del plan o del precio, nunca del cuerpo.
- **Webhooks falsificados**: firma verificada con tolerancia de marca de tiempo; repetir un evento es un duplicado; un evento para un pago desconocido es `ignored`.
- **Eventos tardíos o fuera de orden**: la máquina de estados los rechaza.
- **Respuestas perdidas**: conciliación por la idempotency key.
- **Datos de tarjeta**: solo tokens; los errores del proveedor nunca se muestran (solo van al registro), y los secretos se enmascaran en los registros.
- **Autorización**: un cliente ve solo sus pagos (`404` para los de otros); reembolsar, aprobar y rechazar necesitan `payment.update`; las confirmaciones manuales **siempre se auditan** como eventos de seguridad con quién y por qué.
- **Entre organizaciones**: el pago guarda `organization_id`, y su webhook corre dentro de `runWithTenant` de esa organización ([guía multi-tenant](multi-tenant.md)).
- **Errores comunes evitados**: marcar un timeout como fallido; llamar al proveedor dentro de una transacción de base de datos; confiar en el cuerpo de un webhook sin verificarlo.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|------|-----------|
| `test/e2e/Payments.e2e.test.ts` | `flow 1, direct: the token of the front end pays at once; the plan starts and its quota grows`; `flow 1 with 3-D Secure: requires_action ... then the signed webhook finishes it (processed once)`; `flow 4, manual (SINPE Movil): instructions with the reference, a receipt, and the admin approves; another one is rejected`; `webhooks: a wrong signature, an unknown or disabled provider and a body without id are refused`; `the state machine refuses what does not fit...`; `refunds: partial, then the rest; more than what is left is refused; payment.refunded is published`. |
| el mismo archivo | Las pruebas de concurrencia: `A1, no double charges: 10 identical requests at the same time give 1 payment, and 10 identical refunds give 1 refund`; `A1, no double refunds: 10 refunds of everything with different keys at the same time refund it once`; `A1, a manual payment approved by 5 admins at the same time succeeds once and starts the plan once`; y `A1, no double charges: without Idempotency-Key nothing is created (400); the same key with another request is 422`. |
| `test/integration/Reconciliation.test.ts` | `a payment charged by the provider whose answer is lost stays unknown, cannot be canceled nor paid again, and is closed as succeeded`; `a refund done by the provider whose answer is lost stays unknown, blocks a second refund and is closed as done`; `a payment that never reached the provider fails only after RECONCILE_AFTER_MINUTES...`; `an admin resolves an open refund by hand...`. |
| `test/e2e/MoneyAtTheProvider.e2e.test.ts` | 2.1: `the first card is declined and the second one pays in the same Checkout: the payment stays open and Big is delivered`; `the reconciliation finds a closed payment that Stripe charged (its webhook never arrived)`. |
| `test/e2e/MoneyRenewals.e2e.test.ts` | 2.1: `canceling a payment that Stripe had charged a moment before delivers it: nothing is lost`; `Stripe does not answer: the payment is verified (unknown), and the reconciliation says what it was`. |
| `test/unit/PaymentBasics.test.ts` | `Money: integers in minor units`; `HmacSignature: t=<timestamp>,v1=<HMAC-SHA256 of "<t>.<body>">`; `"to reconcile": the state unknown and the lookups of the providers` (`only a clear refusal is not ambiguous; a timeout, a network error, a 5xx or a bug are`); `FakeProvider: the four flows and signed webhooks, without network`. |
| `test/unit/TransactionsAndPayments.test.ts` | `payments without double charges`: `requires an Idempotency-Key of 1 to 100 characters`, `the hash of a request does not depend on the order of its fields, and changes with any value`. |
| `test/unit/StripeProvider.test.ts`, `PayPalProvider.test.ts`, `TilopayProvider.test.ts` | Los adaptadores contra un doble de `fetch` (nunca los servicios reales): 3-D Secure, firma y tolerancia, y cómo cada uno encuentra un pago cuya respuesta se perdió. |
| `test/unit/BillingBasics.test.ts` | `the payment state machine (one place for every transition)`: `allows the documented paths and refuses everything else`. |

## 7. Para entrevistas

**P:** ¿Qué es una idempotency key y por qué es obligatoria en Tenshi?
**R:** Es un texto único que el cliente envía con una operación para que el servidor reconozca un reintento. El servidor la guarda con un índice único y un hash de la petición: la misma llave y petición devuelve el primer resultado, la misma llave con otra petición es `422`. Es obligatoria porque una opcional es la que se olvida, justo cuando un timeout hace que el cliente reintente.

**P:** El proveedor de pagos da timeout. ¿El pago falló?
**R:** Se desconoce. Pudo haber cobrado. Tenshi guarda el pago como `unknown`, responde `200` con ese estado, bloquea nuevos pagos del usuario y deja que un trabajo de conciliación le pregunte al proveedor (por id o por la idempotency key que enviamos). Solo un rechazo claro, como una tarjeta rechazada, pasa a `failed`.

**P:** ¿Por qué guardar el pago antes de llamar al proveedor?
**R:** Si el proceso se cae después del cobro, ya existe una fila (con su llave) que conciliar. También hace que dos peticiones idénticas concurrentes choquen en la llave única, así que solo una llega al proveedor.

**P:** ¿Cómo manejas webhooks que llegan dos veces o fuera de orden?
**R:** Guardas cada evento una sola vez con una llave única (proveedor e id de evento) y respondes rápido; lo procesas en un «worker» de cola a través de una máquina de estados. Un evento repetido es un duplicado, y un evento que ya no encaja (un "failed" después de "succeeded") se rechaza y se marca `ignored`.

**P:** ¿Cómo pruebas código de pagos sin pagar?
**R:** Adapter + Factory: el código depende de `IPaymentProvider`. Un proveedor falso implementa los cuatro flujos, firma webhooks y puede simular un timeout, un rechazo y una respuesta perdida. Los proveedores reales se prueban con un doble de `fetch`. Una prueba contra un servicio real es opcional y viene apagada por defecto.

## 8. Pruébalo tú

El dinero, las firmas, la máquina de estados y el proveedor falso se prueban sin base de datos:

```bash
npx jest test/unit/PaymentBasics.test.ts test/unit/TransactionsAndPayments.test.ts
```

Observa `only a clear refusal is not ambiguous; a timeout, a network error, a 5xx or a bug are` y `requires an Idempotency-Key of 1 to 100 characters` en la lista de pruebas que pasan.

Luego, con la app en marcha (`npm run dev`, el proveedor falso está activo en la configuración de ejemplo): paga dos veces con la **misma** `Idempotency-Key` y el mismo cuerpo, y compara el `payment.id` (debe ser igual). Cambia el cuerpo y deja la llave para ver el `422`. Por último paga con `payment_method_token: "fake_tok_timeout"`: obtienes `status: "unknown"`, y un segundo pago con otra llave responde `409` hasta que corra el trabajo `tenshi:payments-reconcile` (hasta 15 minutos; la prueba de integración `test/integration/Reconciliation.test.ts` lo ejecuta por ti y necesita la base de datos de pruebas de [TESTING.md](../TESTING.md)).

---
**Anterior:** [Billing: planes, suscripciones, cupones](billing.md) · **Siguiente:** [Créditos de IA](credits.md) · **Índice:** [Índice de la documentación](../README.md)
