# Billing: planes, suscripciones, cupones

> **Módulos cubiertos:** `billing`
> **Nivel:** avanzado  ·  **Tiempo de lectura:** 22 min
> English: [original](../../en/modules/billing.md)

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

Billing responde a "¿qué compró este cliente, hasta cuándo y qué puede hacer con eso?". Tiene **planes** (Free, Pro...), **precios** de cada plan, **suscripciones** de los clientes, **límites** (cuotas) como "100 exportaciones al mes" o "10 miembros", **pruebas gratis** (trials) y **cupones**.

Billing **no** mueve dinero. Cuando hay que pagar un plan, billing se lo pide al módulo `payments` ([guía de pagos](payments.md)), y un pago exitoso inicia la suscripción. Los planes, precios, límites y cupones son **filas de la base de datos**, así que los cambias con la API de admin, no con un despliegue.

## 2. Un ejemplo pequeño y completo

**El catálogo público.** `GET /plans` (solo con API key, sin JWT) muestra lo que se puede comprar. Este es el plan de ejemplo Pro de una base de datos nueva en modo single (la lista también tiene `free`; aquí está abreviada):

```bash
curl http://localhost:3000/plans -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "plans": [
      {
        "id": 2, "code": "pro", "name": "Pro", "description": "For a growing team, with your brand",
        "price": 700, "price_display": "7.00", "per_seat": false, "currency": "USD", "interval": "month", "trial_days": 0,
        "prices": [
          { "id": 1, "type": "recurring", "amount": 700, "amount_display": "7.00", "per_seat": false, "currency": "USD",
            "interval": "month", "interval_count": 1, "period_count": null, "trial_days": 0, "status": "active" }
        ],
        "features": ["branding"],
        "limits": [{ "metric": "exports_per_month", "limit": 100, "period": "month" }],
        "credits": [],
        "is_default": false
      }
    ],
    "default_plan": "free",
    "payment_providers": [
      { "name": "fake", "flows": ["direct", "redirect", "embedded", "manual"] },
      { "name": "manual", "flows": ["manual"] }
    ]
  },
  "info": "Get Entries Successful"
}
```

| Campo | Significado |
|-------|-------------|
| `price` | **Entero en unidades menores** (centavos): `700` es US$7.00. Nunca un número decimal. `price_display` es solo para mostrar. |
| `per_seat` (del plan y de cada precio) | `true`: el monto es de **una persona**, y la empresa paga `monto × asientos` ([3.12](#312-cobro-por-asiento)). En los ejemplos es `false`. |
| `prices[].type` | `recurring` (se renueva), `prepaid` (N períodos pagados de una vez) o `lifetime` (un solo pago). |
| `limits[]` | Cuotas. `metric` termina con el período: `exports_per_month`. Una métrica sin período (`members`, `client_workspaces`) es un conteo de lo que existe ahora (`period: "lifetime"`). |
| `features[]` | «Feature flags» (interruptores de función) que incluye el plan. |
| `default_plan` | El plan de los usuarios sin suscripción. |
| `payment_providers` | Los proveedores activos, con sus flujos. |

**Los planes de ejemplo.** Cuando la tabla `plans` está vacía en el primer arranque, billing escribe ejemplos neutros para que los
renombres o los reemplaces desde la API de admin (`tenshi/billing/PlanSeeder.ts`):

| Plan | Precio | Límites | Funciones |
|------|--------|---------|-----------|
| `free` (el de defecto) | 0 | `exports_per_month` 5; en modo multi, `members` 2 | — |
| `pro` | US$7.00 al mes | `exports_per_month` 100; en modo multi, `members` 10 | `branding` |
| `agency` (solo con `TENANCY.SUB_ACCOUNTS`) | US$29.00 al mes | `members` 10, `client_workspaces` 3, `exports_per_month` 500 | `branding`, `white_label` |

`exports_per_month` es una cuota de ejemplo (`POST /examples/quota/export` la gasta). En modo single no hay asientos, así que ningún
plan tiene límite de `members`.

**Una suscripción de pago.** El monto se lee **siempre** del precio, nunca de la petición. `Idempotency-Key` es obligatoria (se explica en la [guía de pagos](payments.md)).

```bash
curl -X POST http://localhost:3000/me/subscription \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Idempotency-Key: {{unique_key}}" -H "Content-Type: application/json" \
  -d '{ "plan_code": "pro", "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

La respuesta trae el pago (`status: succeeded`, `amount: 700`, mira la guía de pagos) y la suscripción:

```json
{
  "subscription": {
    "id": 1041,
    "plan_code": "pro",
    "quantity": null,
    "status": "active",
    "current_period_start": "2026-11-30T00:09:36.000Z",
    "current_period_end": "2026-12-30T00:09:36.000Z",
    "cancel_at_period_end": false,
    "canceled_at": null,
    "past_due_since": null,
    "ended_at": null,
    "provider": "fake",
    "has_saved_payment_method": true,
    "created_date": "2026-11-30T00:09:36.000Z"
  }
}
```

(se muestra sin el sobre y sin `user_id`). `GET /me/usage` muestra entonces la cuota:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "plan": "pro",
    "seats": null,
    "metrics": [
      { "metric": "exports_per_month", "period": "month", "limit": 100, "used": 0, "remaining": 100,
        "resets_at": "2027-01-01T00:00:00.000Z" }
    ]
  },
  "info": "Get Entry Successful"
}
```

La mayoría de las métricas son **contadores** de lo consumido en el período (`consumeQuota`). Dos son un **inventario** de
la organización, contado como está ahora: `members` (sus asientos: miembros activos más invitaciones pendientes) y
`client_workspaces` (los espacios que una agencia todavía tiene). Su límite se revisa donde se crean las filas, y
`GET /me/usage` muestra esa misma cuenta: el módulo dueño de las filas registra cómo contarlas (`registerLiveUsage` en
`tenshi/billing/LiveUsage.ts`). Una métrica tuya que sea un inventario (los proyectos que existen, por ejemplo) puede hacer
lo mismo; sin contador se lee de los contadores de consumo. El modo single no tiene organización, así que ahí toda métrica
es un contador, salvo un inventario que también tiene una persona: las fuentes del RAG (`rag.documents`, `rag.storage_mb`) se registran con `{ everyMode: true }` y cuentan para la persona.

**Admin: un plan y un precio.** El admin necesita los permisos `plan.*` y `plan_price.*` (un cliente recibe `403`).

```bash
curl -X POST http://localhost:3000/plan/add -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "starter", "name": "Starter", "limits": { "exports_per_month": 10 }, "features": ["exports"], "credits": { "ai": 300 } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 140, "code": "starter", "name": "Starter", "description": null,
    "price": 0, "price_display": "0.00", "per_seat": false, "currency": "USD", "interval": null, "trial_days": 0,
    "prices": [], "features": ["exports"],
    "limits": [{ "metric": "exports_per_month", "limit": 10, "period": "month" }],
    "credits": [{ "type": "ai", "credits": 300, "rollover_max": 0, "overage_max": 0 }],
    "is_default": false, "is_public": true, "status": "active", "sort_order": 0
  },
  "info": "Plan created"
}
```

```bash
curl -X POST http://localhost:3000/plan_price/add ... \
  -d '{ "plan_id": 140, "amount": 1000, "currency": "USD", "interval": "month", "trial_days": 14 }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 232, "plan_id": 140, "type": "recurring", "amount": 1000, "amount_display": "10.00", "per_seat": false, "currency": "USD",
    "interval": "month", "interval_count": 1, "period_count": null, "trial_days": 14,
    "provider_price_ids": {}, "status": "active", "sort_order": 0
  },
  "info": "Price created"
}
```

**Una prueba gratis, una vez por cuenta.** Suscribirse a un precio con `trial_days` inicia una prueba y **ningún pago**:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "subscription": {
      "id": 1045, "plan_code": "starter", "status": "trialing",
      "current_period_start": "2026-11-30T00:09:38.547Z", "current_period_end": "2026-12-14T00:09:38.547Z",
      "cancel_at_period_end": false, "provider": null, "has_saved_payment_method": false
    },
    "payment": null,
    "next_action": { "type": "none" }
  },
  "info": "The free trial started"
}
```

**Cambiar de plan con prorrateo.** Un cliente paga US$10 al mes; lleva usados 10 días de 30; pasa al plan de US$30:

```bash
curl -X POST http://localhost:3000/me/subscription/change ... -H "Idempotency-Key: {{unique_key}}" \
  -d '{ "price_id": 233, "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "change": {
      "id": 96, "subscription_id": 1047, "from_price_id": 234, "to_price_id": 233, "from_quantity": null, "to_quantity": null,
      "kind": "upgrade", "status": "applied", "effective_at": "2026-11-30T00:09:39.000Z",
      "credit": 666, "charge": 2334, "payment_id": 2858
    },
    "subscription": { "id": 1047, "plan_code": "business", "status": "active", "...": "..." },
    "payment": { "id": 2858, "amount": 2334, "amount_display": "23.34", "status": "succeeded", "purpose": "change", "...": "..." },
    "next_action": { "type": "none" }
  },
  "info": "The plan changed now (with its prorated credit)"
}
```

(`...` marca campos quitados por espacio.) El cliente pagó `3000 - 666 = 2334`: 666 es el crédito por los 20 días sin usar del precio viejo: `floor(1000 × 20 / 30) = 666`. Bajar de plan es distinto: el cambio es `kind: "downgrade"`, `status: "scheduled"`, `charge: 0`, y `effective_at` es el final del período actual (`info: "The plan changes at the end of the current period"`).

**Cupones.** El admin crea un cupón limitado a **3 canjes** en total y 1 por cliente:

```json
{
  "data": {
    "id": 140, "code": "TENOFF", "name": "Ten off", "discount_type": "percent", "percent_off": 10,
    "amount_off": null, "currency": null, "duration": "once", "duration_periods": null,
    "max_redemptions": 3, "redeemed_count": 0, "max_per_owner": 1, "expires_at": null,
    "applies_to_plans": [], "applies_to_prices": [], "status": "active"
  },
  "info": "Coupon created"
}
```

Un cupón nuevo cuyo `expires_at` ya pasó se rechaza (`400`, `out_of_range` en `expires_at`, con `params.min`, el momento después del que debe estar): nadie podría canjearlo nunca. Al editar se puede poner una fecha pasada, para terminar un cupón ya.

Un cliente lo canjea (`POST /me/coupons/redeem`, encabezado `Idempotency-Key`, cuerpo `{ "code": "TENOFF" }`):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 237, "coupon_id": 140, "code": "TENOFF", "name": "Ten off", "discount_type": "percent", "percent_off": 10,
    "amount_off": null, "currency": null, "duration": "once", "uses_left": 1, "status": "active"
  },
  "info": "Coupon redeemed: your next charges are discounted"
}
```

Canjearlo otra vez responde `409`: `"You already redeemed this coupon as many times as it allows"`. El **siguiente cobro** de ese cliente tiene 10 % de descuento, redondeado hacia abajo: la suscripción a Pro cuesta `630` en vez de `700` (`amount_display: "6.30"`), y el cupón muestra entonces `uses_left: 0`.

**¿Quién es el cliente?** En modo `single` el dueño de una suscripción es el **usuario**. En modo `multi` ([guía multi-tenant](multi-tenant.md)) es la **organización**: todos los miembros comparten su plan y sus cuotas, y solo un miembro con el permiso `organization.billing` (los roles admin y owner) puede pagar, cambiar o cancelar. Un miembro común que intenta pagar recibe `403`; un miembro de la organización ve `"plan": "pro"`; **otra** organización sigue viendo el plan por defecto con `"subscription": null`. Cuando un proyecto cambia de modo, `npm run tenancy:to-multi` y `tenancy:to-single` pasan la suscripción, los contadores, la prueba y la billetera de créditos entre el usuario y la organización de la que es dueño (con `to-multi --strategy=per-user` cada cliente es dueño de una organización propia, así que los registros de cada cliente van a la suya), y listan lo ambiguo en vez de adivinar ([guía multi-tenant](multi-tenant.md)).

## 3. Cómo funciona por dentro

**Las tablas** (migraciones en `tenshi/migrations/billing/`):

| Tabla | Qué guarda |
|-------|------------|
| `plans`, `plan_prices`, `plan_limits`, `plan_features`, `plan_credits` | El catálogo. `plan_credits` lo lee la [guía de créditos](credits.md). |
| `subscriptions` | Una suscripción actual por dueño (`current_owner`, `tenant_id`). |
| `usage_counters` | Los contadores de cuota por dueño, métrica y período. |
| `billing_trials` | Una fila por dueño que tuvo una prueba (`owner_id` único). |
| `subscription_changes` | Cada cambio de plan, con su Idempotency-Key (única). |
| `subscription_periods` | Una fila por período de una suscripción (único por suscripción e inicio). Se escribe cuando el período **empieza** (3.7), nunca cuando se paga. |
| `subscription_free_charges` | Una fila por cobro de 0 (un cupón de 100 %, o un crédito que lo cubre todo), único por su Idempotency-Key. Es lo que responde una petición repetida (3.7). |
| `coupons`, `coupon_redemptions` | Los cupones y quién los canjeó. |

**El catálogo en memoria.** `PlanCatalog` lee las cinco tablas a memoria, porque las cuotas y los feature flags se leen en muchas peticiones. Se recarga solo cuando se mueve la marca de versión `plans` (`PLANS.CACHE_CHECK_SECONDS`, 1 s), el mismo mecanismo que usan los permisos ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)). Cada cambio de admin corre en una transacción, mueve la marca y publica un evento auditado (`plan.created`, `plan_price.archived`, `coupon.deleted`...).

**Tipos de precio** (`tenshi/billing/Periods.ts`): `recurring` tiene `interval` (day, week, month, year) e `interval_count`; `prepaid` paga `period_count` períodos de una vez, el siguiente período empieza solo y la suscripción **expira** al final (un evento de aviso `subscription.expiring` sale `PLANS.EXPIRY_NOTICE_DAYS` días antes); `lifetime` es un solo pago y nunca termina, con períodos mensuales por dentro (para que un sistema de créditos pueda dar créditos cada mes). Los finales de período respetan el calendario: un mes después del 31 de enero es el último día de febrero, y la zona horaria es `PLANS.TIMEZONE`.

**Varios meses de una vez, con descuento.** Un precio es siempre el monto final, y un plan puede tener varios. Así que «15 % menos si pagan 6 meses» no es un cupón ni una regla: es un precio más. Con un mes de 10.00, seis meses con 15 % menos son 10.00 × 6 × 0.85 = 51.00:

```bash
curl -X POST http://localhost:3000/plan_price/add ... \
  -d '{ "plan_id": 140, "amount": 5100, "currency": "USD", "interval": "month", "interval_count": 6 }'
```

- Un año es `"interval": "year"`. Lo que ve el cliente es lo que se cobra, y se renueva a ese mismo precio cada 6 meses, o cada año.
- La web de Tenshi hace la cuenta: en el editor de un plan escribes el porcentaje de 6 y de 12 meses, y ella hace esos precios a partir del mensual. La página de precios muestra el ahorro sola, contra el precio mensual del mismo plan («Ahorra 20 %, 8.00 al mes»).
- Para cambiar el descuento, archiva ese precio y haz otro (mira abajo). Quien ya lo paga lo conserva.
- **Con créditos en el plan, el descuento tiene un límite.** Los créditos se dan cada mes, también cuando el año se paga de una vez, así que cada mes tiene que pagar su propia IA. Un plan o un precio que la vendería a pérdida responde `400` con `data.reason: "ai_at_a_loss"` y no se guarda nada ([Créditos de IA, «Nunca a pérdida»](credits.md)).

| ¿Cuál elijo? | Elige | Ejemplo |
|---|---|---|
| Quien paga más meses paga menos, siempre y para todos | Un precio de 6 o de 12 meses | «Ahorra 20 % pagando el año» |
| Una campaña, con una fecha o un número de usos | Un cupón: un código que el cliente escribe | «BLACK50», hasta el domingo, 100 usos |
| Un trato especial para un cliente | Un cupón de un solo uso | 30 % menos para el primer cliente de una agencia |

**Un precio usado nunca se edita.** Si una suscripción o un pago apunta a un precio, `PUT /plan_price/edit` responde `409` y te dice que lo **archives** (`POST /plan_price/archive?id=`) y crees uno nuevo al lado. Un plan en uso tampoco se puede borrar. Los clientes antiguos conservan lo que compraron.

**Comprar** (`POST /me/subscription`): el controlador lee el dueño (el usuario, o la organización en multi; con `organization.billing`), elige el precio (`price_id`, o el precio por defecto del plan), aplica el cupón si hay uno y llama a `PaymentService.startPayment` con la Idempotency-Key del dueño. Si el cobro final es **0** (un cupón de 100 %, o crédito que sobra), el plan empieza sin un pago (`SUBSCRIPTION_STARTED_FREE`). Si no, la suscripción empieza **cuando el pago tiene éxito** (incluso más tarde, por «webhook»).

**Prueba una vez por dueño.** La fila de `billing_trials` tiene un `owner_id` único, así que la segunda petición del mismo dueño no puede crear otra, ni siquiera con 10 peticiones a la vez (decide la base de datos). Cancelar y suscribirse otra vez es una suscripción de pago. En `multi` la prueba pertenece a la organización. Que la tarjeta se pida al inicio o al final de la prueba es un ajuste: mira la [sección 3.2](#32-la-prueba-la-tarjeta-al-inicio-o-al-final).

**Cambio de plan** (`PlanChangeService`, reglas en `Proration.ts`, enteros y `BigInt`, nunca punto flotante):
1. Solo entre precios `recurring` de la **misma moneda**.
2. Es un **upgrade** si el precio nuevo cuesta más *por unidad de tiempo* (se compara multiplicando en cruz, sin división).
3. Upgrade: se aplica ahora y el período vuelve a empezar; `credit` es la parte sin usar de **lo que de verdad se pagó** por el período (pagado completo: `floor(precio viejo × tiempo sin usar / período)`; con un cupón, una devolución o saldo: [3.15](#315-el-dinero-cuadra-siempre)); `charge = precio nuevo − credit`. Si el crédito es mayor que el precio, el resto es saldo del dueño para los siguientes cobros. Una excepción: **más asientos en el mismo precio** no empiezan un período, pagan solo los asientos agregados por el tiempo que queda ([3.12](#312-cobro-por-asiento)). Un cobro proporcional por debajo de `PLANS.MIN_PRORATED_CHARGE` (0.50 USD por defecto) no se cobra y el cambio se aplica.
4. Downgrade: se programa para el final del período (`PLANS.DOWNGRADE_AT_PERIOD_END`, true); la renovación cobra el precio nuevo.
5. En una prueba gratis cambia sin dinero.
6. Un cambio por petición: una fila en `subscription_changes` con la llave única `<owner>:<Idempotency-Key>`, la suscripción bloqueada (`FOR UPDATE`) y la llave revisada otra vez bajo el bloqueo. Diez peticiones idénticas hacen 1 cambio y 1 pago.

**Cupones** (`CouponService`): canjear bloquea la fila del cupón (`SELECT ... FOR UPDATE`) y revisa el límite total y el límite por dueño **dentro del mismo bloqueo**, así que la cuota es exacta bajo concurrencia. Un cupón baja el **siguiente** cobro (alta o renovación); el uso se cuenta cuando el pago tiene éxito. Así, un pago que falla le deja el cupón al dueño: escrito de nuevo cuando vuelve a pagar, es ese mismo cupón (la cotización y la compra lo tienen, y se cuenta una vez), no «ya canjeado». Un cupón no descuenta un cobro prorrateado de un cambio de plan (se dejó simple a propósito). En un precio por asiento se resta una sola vez del total, nunca una vez por asiento.

**Un cupón y un proveedor que renueva solo** (Stripe, PayPal «automatic»). Ese proveedor cobra **su** precio completo y no conoce el cupón, así que solo lleva una suscripción cuyo próximo cobro es el precio completo. Con un cupón **renueva Tenshi**, por el monto con descuento: una compra con cupón es un solo pago; un cupón canjeado después (`POST /me/coupons/redeem`) termina la suscripción en el proveedor, no cobra nada y deja las fechas igual. Desde ahí `renews_automatically` es `false`, `next_charge` dice el total con descuento y el dueño recibe el aviso para pagar. A nadie se le cobra más de lo que dijo la pantalla; el costo es que el dueño paga cada renovación a mano. Si el proveedor no responde en ese momento, Tenshi renueva igual y el job se lo vuelve a pedir hasta que termine la suya ([3.15](#315-el-dinero-cuadra-siempre)); si cobra mientras tanto, ese cobro queda como saldo del dueño.

**Mantenimiento.** El trabajo («job») `tenshi:subscriptions` corre cada `PLANS.MAINTENANCE_INTERVAL_MINUTES` (60 por defecto, live): le pide al proveedor que termine lo que ya no debe cobrar, libera los cambios cuyo pago se cerró, renueva con un método de pago guardado (un trabajo de cola), pone `past_due` cuando falla el cobro (una suscripción que renueva el proveedor lo espera: [3.15](#315-el-dinero-cuadra-siempre)), expira después de `PLANS.GRACE_DAYS` (3), cancela las marcadas con `cancel_at_period_end`, avanza los períodos prepaid y lifetime, aplica los downgrades programados y arranca en su fecha los periodos pagados por adelantado (3.7). Cada suscripción corre dentro de `runWithTenant` de su organización.

**El evento `billing.period_started`** sale **una sola vez** por período (fila única en `subscription_periods`), con `periodId`, plan, precio, dueño y organización. Un oyente, como el módulo de créditos de IA, usa `periodId` como su idempotency key.

**Cuotas.** Una ruta protegida con `requireQuota("exports_per_month", 1)` consume la cuota con un único `UPDATE` atómico cuya condición contiene el límite, así que 30 peticiones en paralelo nunca lo pasan. La respuesta trae los encabezados `X-Quota-Limit`, `X-Quota-Remaining` y `X-Quota-Reset`. Al pasarse del límite responde `402` ("mejora tu plan") cuando existe un plan mejor, o `429` cuando no (con `Retry-After`). Ambos traen `data: { reason: "quota_exceeded", metric, limit, resets_at }` (`resets_at` es una fecha ISO, `null` cuando la cuota nunca se reinicia).

**Las filas de una tabla.** El generador escribe este límite por ti con `--plan-limit` ([cuántas permite un plan](../core/modules-and-generator.md#cuántas-permite-un-plan)). Es una línea en cada ruta, y puedes escribirla en una ruta tuya:

```ts
const requestHandler = new RequestHandlerBuilder(res, req)
    .setMethod("addOrder")
    .isValidateRole("ORDER")
    .spendQuota("orders_per_month")   // una por cada fila que se guarda, en /add y en /add_multiple
    .build();
// .returnQuota("brands") en las rutas que borran: solo para un límite sin periodo
```

Se revisa después del permiso, así que una llamada rechazada no gasta nada, y lo que no se guardó se devuelve antes de la respuesta. El rechazo de una lista trae dos números más: `requested` y `remaining`.

| ¿Cuál elijo? | Usa | Ejemplo |
|---|---|---|
| Cuenta cada fila que se guarda | `spendQuota` en el builder (lo escribe el generador) | Pedidos, marcas, proyectos |
| Cuenta cada llamada, haga lo que haga | `requireQuota` antes del manejador | Una exportación, un reporte |
| Tu propio código crea las filas, fuera de esas rutas (una tarea, una importación) | `consumeQuota` antes, `releaseQuota` si falla | Pedidos que llegan de otro sistema |

Un límite que se agrega a una tabla que ya tiene filas empieza de cero: las filas viejas no se cuentan.

**Llamadas rechazadas (402 y 429): la razón estable.**

Un cliente decide qué mostrar por `data.reason`, nunca por el texto de `info`: el texto es para las personas y puede cambiar o traducirse, un código estable no (es el estándar de la industria en errores de API). Todo `402` y todo `429` de una cuota o de un límite de peticiones tiene una. `data` nunca lleva el valor de una fila, una clave ni un mensaje del proveedor de IA.

| Estado | `data.reason` | `data` extra | Qué muestra el cliente |
|---|---|---|---|
| 402 | `insufficient_credits` | ninguno (una corrida: también el saldo) | Comprar créditos |
| 400 | `ai_at_a_loss` | ninguno (`info` trae las cifras) | A quien edita los planes: subir el precio, o dar menos créditos (ver [créditos](credits.md)) |
| 402 | `credit_cap` | `cap` (`wallet` o `person`), `source`, `limit`, `used`, `resets_at` | Esperar hasta `resets_at`, o pedirle a quien maneja la facturación que suba el tope (ver [créditos](credits.md)) |
| 402 | `quota_exceeded` | `metric`, `limit`, `resets_at` | Cambiar de plan (un plan mejor permite más) |
| 429 | `quota_exceeded` | `metric`, `limit`, `resets_at`; encabezado `Retry-After` | Esperar hasta `resets_at` (ningún plan permite más) |
| 402 | `seats_limit`, `client_workspaces_limit` | `metric`, `limit`, `used`, `plan`... y `per_seat` en `seats_limit` | Cambiar de plan; con `per_seat: true`, comprar más asientos (`POST /me/subscription/seats`, [3.12](#312-cobro-por-asiento)) |
| 402 | `rag_limit` | `metric` (`rag.documents` o `rag.storage_mb`), `limit`, `used`, `plan`, `upgrade_available` | Borrar una fuente, o cambiar de plan (ver [embeddings-and-rag](embeddings-and-rag.md)) |
| 402 | `feature_not_in_plan` | `feature`, `plan`, `upgrade_available` | Cambiar de plan |
| 429 | `rate_limited` | encabezado `Retry-After` | Esperar un momento (demasiadas peticiones) |
| 429 | `provider_rate_limited` | ninguno | Reintentar más tarde (el proveedor de IA está limitando; no es la cuota de la persona) |
| 429 | `account_locked` | encabezado `Retry-After` | Esperar (ver [auth](auth.md)) |

Las demás respuestas de una llamada de IA que falla (`limit`, `structured_output`, `unavailable`, `timeout`, `config`...) llevan `data: { reason: <el código del error> }` sin detalle del proveedor.

**Rutas.**

| Ruta | Quién |
|------|-------|
| `GET /plans` | Solo API key |
| `GET /me/subscription`, `GET /me/usage`, `GET /me/coupons` | cualquier usuario (en multi, de la organización) |
| `GET /me/subscription/quote`, `GET /me/coupons/quote`, `GET` y `PUT /me/billing_details` | cualquier usuario; en multi `organization.billing` |
| `POST /me/subscription`, `/me/subscription/cancel`, `/me/subscription/change`, `/me/coupons/redeem` | cualquier usuario; en multi `organization.billing` |
| `POST /me/subscription/seats`, `GET /me/subscription/seats/quote` (solo en multi) | `organization.billing` |
| `/plan/*`, `/plan_price/*`, `/coupon/*` | permisos de admin `plan.*`, `plan_price.*`, `coupon.*` |
| `GET/POST/PUT /subscriptions` | permiso de admin `subscription.*` (asignar un plan a mano) |

**Configuración** (`PLANS`, todo en vivo): `GRACE_DAYS` 3, `CACHE_CHECK_SECONDS` 1, `DOWNGRADE_AT_PERIOD_END` true, `EXPIRY_NOTICE_DAYS` 7, `AUTO_RENEWAL_NOTICE_DAYS` 15, `TIMEZONE` `UTC`. Mira [la referencia de configuración](../CONFIGURATION.md). **Si vienes de una versión 2.0 antigua:** `PLANS.CATALOG` y `PLANS.DEFAULT_PLAN` pasaron a la base de datos; el primer arranque importa el catálogo viejo una vez y avisa hasta que quites las llaves ([UPGRADING](../UPGRADING.md)).


### 3.1 Reanudar, cotizar un cambio y qué pasa cuando un cobro falla

- **Reanudar** (`POST /me/subscription/resume`; en multi-tenant pide `organization.billing`). Deshace el cancelar al fin del período mientras el período no haya terminado; no cobra nada. `409` con `reason` `nothing_to_resume` (no hay suscripción vigente, o su período ya terminó) o `closing_scheduled` (la organización está por cerrarse: deshaz eso primero). Una suscripción que no estaba marcada para terminar responde `200` con `resumed: false`, así que reintentar tras un timeout es seguro. El evento `subscription.resumed` se audita.
- **Cotizar una compra** (`GET /me/subscription/quote?plan_code=&price_id=&quantity=&coupon_code=`). Lo que cobraría ahora `POST /me/subscription` a quien todavía no tiene el plan: mira [3.15](#315-el-dinero-cuadra-siempre).
- **Cotizar un cambio** (`GET /me/subscription/change/quote?price_id=`). No escribe nada: ni cambio, ni pago, ni suscripción. Responde `kind`, `applies` (`now` o `period_end`), `in_trial`, los dos precios, `credit`, `charge_now`, `leftover_credit`, los textos `*_display`, las fechas del período nuevo y `added_seats_until` (solo al sumar asientos en el mismo precio, 3.12). Corre la misma función que el cambio real (`tenshi/billing/ChangeDecision.ts`, sobre `Proration.ts`) y un test comprueba que `charge_now` y `credit` son iguales a lo que cobra `POST /me/subscription/change`.
- **Fechas claras en `GET /me/subscription`:** `trial_ends_at` (prueba gratis), `past_due_since` (cuándo falló por primera vez el cobro de la renovación), `next_retry_at` (cuándo se vuelve a intentar; `null` si no quedan reintentos o Tenshi no puede cobrarla solo: sin método guardado, o el proveedor la renueva) y `grace_ends_at` (`past_due_since` + `PLANS.GRACE_DAYS`: el plan sigue funcionando hasta entonces y luego expira), más `renewal_attempts`. Todas se calculan desde fechas guardadas.
- **Reintentos de un cobro fallido.** Antes, una renovación fallida pasaba a `past_due` y nunca se volvía a intentar. Ahora `PLANS.RETRY_DAYS` (por defecto `[1, 2]`) lista los días después de `past_due_since` en que se vuelve a cobrar el método guardado; solo cuentan los días menores que `PLANS.GRACE_DAYS` y `[]` apaga los reintentos. El reintento número *i* vence cuando `past_due_since <= ahora - RETRY_DAYS[i]`; el job lo **reclama** con `UPDATE ... SET renewal_attempts = i + 1 WHERE renewal_attempts = i` (gana un solo proceso) y encola el cobro con su propia clave de job y de pago (`...:r<i+1>`). Un job que corre tarde, o dos veces, hace el reintento una sola vez. Si un reintento funciona, la suscripción se renueva y se limpia el estado de atraso.
- **Avisos** (módulo notification, en el idioma de cada persona, en la app y por correo): **termina la prueba gratis** (`subscription.trial_ending`, una vez, `PLANS.TRIAL_NOTICE_DAYS` antes, por defecto 3, `0` = apagado) y **falló un cobro** (`subscription.renewal_failed`, tras el primer fallo y tras cada reintento fallido; el texto dice la fecha del próximo reintento, o que no hay, y hasta cuándo funciona el plan). En modo single los recibe el usuario; en multi-tenant, los dueños y administradores de la organización.
- **Cada cuánto corre el job.** `tenshi:subscriptions` sigue `PLANS.MAINTENANCE_INTERVAL_MINUTES` (por defecto **60**, como el cobro por hora de Stripe). Cambia **sin reiniciar**: la recarga en caliente publica `config.changed` y el planificador reemplaza la tarea (una función como cron de un job, ver [Cola y jobs](queue-and-jobs.md)). Todo lo que hace el job es **por fecha de vencimiento y se reclama una sola vez** (renovaciones: `current_period_end <= ahora`; reintentos y fin de los días de gracia: `past_due_since`; cancelar al fin del período y bajadas programadas: el estado guardado; los períodos prepago y lifetime se ponen al día en un bucle; los avisos se marcan con un `UPDATE`), nunca por "corrió hace X minutos". Un intervalo más largo solo retrasa lo que ya venció, hasta el intervalo; nada se salta ni se repite, y la suscripción sigue funcionando mientras tanto. El cierre programado de una organización (`tenshi:organization-closings`) es otro job, también por fecha.
- **Respuestas con tipo.** `/plans`, `/me/subscription`, `/me/usage`, contratar, cambiar, cotizar, cancelar, reanudar, `/plan`, `/plan_price` y `/subscriptions` tienen schemas en `openapi.json` (`tenshi/builtin/billing/BillingSchemas.ts`). `GET /plan/get_all` y `GET /plan/get` agregan `active_subscribers` y `trial_subscribers`.
- **El cobro se pausa mientras una empresa está suspendida** (la consola de plataforma, ver [Multi-tenant](multi-tenant.md), sección 3.5). La suscripción actual se marca en pausa (`subscriptions.paused_at`) y todos los jobs de billing la saltan: sin renovación, sin reintento de un cobro fallido, sin correo de cobro y sin vencimiento. Al reactivar la empresa, el fin del período se corre por el tiempo que estuvo suspendida, así que los días pagados que quedaban al suspenderla siguen ahí: pagada hasta el 2026-12-31, suspendida el 10-12 y reactivada el 15-12 queda pagada hasta el 2027-01-05. Una suscripción `past_due` sigue `past_due` y el reloj de su cobranza continúa desde donde quedó. Un período que ya había terminado sigue terminado (su renovación estaba en el aire). Los créditos se conservan. Sin el módulo billing no hay nada que pausar. Una suscripción que maneja un proveedor externo (Stripe) no se pausa en el proveedor: Tenshi no lo llama, y el proveedor sigue cobrando.

| Archivo | Qué mirar |
|---------|-----------|
| `test/integration/BillingRetries.test.ts` | el reintento del día 1 y del día 2 (una vez, aunque el job llegue tarde o corra dos veces), las fechas de la respuesta, sin reintento sin método guardado, el aviso de prueba una vez |
| `test/e2e/SubscriptionResumeQuote.e2e.test.ts`, `test/e2e/BillingPlans.e2e.test.ts` | reanudar; la cotización es igual al cobro del cambio real |
| `test/unit/ChangeDecision.test.ts`, `test/unit/RetrySchedule.test.ts`, `test/unit/JobInterval.test.ts` | las reglas puras |
| `test/e2e/ContractResponsesBilling.e2e.test.ts` | respuestas reales contra los schemas |

### 3.2 La prueba: la tarjeta al inicio o al final

**La prueba con la tarjeta al inicio o al final** (`PLANS.TRIAL_PAYMENT_METHOD`, en vivo; `GET /app/capabilities` la muestra como `billing.trial_payment_method` para que la web sepa qué pantalla dibujar). El modo se guarda en la prueba (`billing_trials.card_mode`), así que cambiar el ajuste después nunca cambia una prueba que ya empezó.

- **`"end"` (el valor por defecto).** `POST /me/subscription` sobre un plan con prueba la inicia de inmediato, sin método de pago: la respuesta trae `payment: null` y una suscripción `trialing`. Antes de que termine la prueba el dueño agrega un método de pago (las rutas de compra de siempre). El aviso `subscription.trial_ending` dice "agrega un medio de pago antes del *fecha*". **Si la prueba termina y no hay método de pago,** no se cobra nada y no se pierde nada: la suscripción pasa a `past_due`, sigue funcionando durante `PLANS.GRACE_DAYS`, el dueño recibe el aviso de cobro fallido y expira al terminar los días de gracia si no se arregla. No se cobra nada y no se borra ningún dato.
- **`"start"`.** La misma petición responde un pago de propósito `trial_setup` con monto `0` y un `next_action`: la web lo sigue (el checkout del proveedor o el token directo) para **guardar un método de pago sin cobrar nada**. La suscripción pasa a `trialing` **solo cuando el método queda guardado** (hasta entonces `subscription` es `null` y el dueño no tiene prueba). Al terminar la prueba el job cobra el método guardado: un rechazo da `past_due`, con los reintentos de `PLANS.RETRY_DAYS`. **Cancelar durante la prueba no cobra nada** y el acceso sigue hasta que la prueba termina; Tenshi además le pide al proveedor que detenga los cobros que haría (ver [Pagos](payments.md), «La configuración de la prueba», para cómo lo hacen Stripe y PayPal). Una prueba cancelada no recibe el aviso de fin de prueba; si se reanuda antes del final, vuelve. El aviso dice "cobraremos *monto* el *fecha* a la tarjeta terminada en *4242*". Un proveedor que no puede guardar un método (`manual`) responde `400` y dice que uses otro proveedor o `"end"`; Stripe necesita `PROVIDER_PRICE_IDS.STRIPE` en el precio, PayPal necesita `RENEWAL: "automatic"` y un plan de facturación con un ciclo de prueba en `PROVIDER_PRICE_IDS.PAYPAL` (con `"manual"` PayPal guardaría la tarjeta con una suscripción que cobra sola, así que responde `400` como `manual`), y Tilopay guarda la tarjeta en su propia página y Tenshi la cobra cuando la prueba termina (ver [Pagos](payments.md#tilopay-la-tarjeta-guardada)). **Con un cupón y un proveedor que renueva solo** (Stripe, PayPal «automatic») la prueba empieza de inmediato sin método de pago, como en `"end"`: la respuesta trae `payment: null`. El proveedor cobraría el precio completo al terminar la prueba; así el dueño paga el precio con descuento.
- **Ambos modos** respetan `PLANS.TRIAL_PER_OWNER_ACCOUNT` (una prueba por cuenta dueña, decidida por un índice único) y una Idempotency-Key repetida devuelve el mismo pago, nunca una segunda prueba.

*¿Cuál elijo?*

| Si... | Elige |
|-------|-------|
| Quieres el mayor número de registros y que un visitante pruebe el producto sin tarjeta | `"end"` |
| Tus usuarios son pequeños negocios o estudiantes y pedir la tarjeta en la puerta los espanta | `"end"` |
| Quieres que quienes se quedan paguen solos, sin un paso en el medio | `"start"` |
| Tu producto te cuesta dinero real durante la prueba (llamadas de IA, SMS) y no puedes pagar por gente que nunca paga | `"start"` |
| Vendes con un proveedor que no puede guardar un método (transferencia manual) | `"end"` |
| Tus precios son bajos y la persona decide sola (una herramienta personal, un plan mensual pequeño) | `"end"` |
| Vendes a empresas (B2B) o tus precios son altos, y prefieres menos pruebas pero más serias | `"start"` |

Los dos son estándar de la industria: muchos SaaS empiezan la prueba sin tarjeta y muchos productos B2B la piden al inicio; ninguno es un parche. Los números de siempre: pedir la tarjeta al inicio da **menos** pruebas pero una **proporción mucho mayor** de pruebas que pasan a pago; no pedirla da más pruebas y menos pagadores, y necesita que el aviso y los días de gracia hagan su trabajo. Si aún no lo sabes, empieza con `"end"` y mira cuántas pruebas pasan a pago antes de cambiar.

**Cotizar un cupón** (`GET /me/coupons/quote?code=&price_id=` o `?code=&pack_id=`). Dice qué haría un cupón con el primer cobro del precio de un plan o de un paquete de créditos de IA: `price`, `discount_amount`, `total`, `currency` y el descuento (`type`, `percent_off` o `amount_off`, `duration`, cuántos cobros `charges` dura). No escribe nada: `redeemed_count` no cambia y el dueño no "tiene" el cupón después (se canjea con `POST /me/coupons/redeem`). Un cupón que no se puede usar responde con `data.reason`: `not_found` (`404`, también un cupón borrado), `not_redeemable` (archivado o vencido), `limit_reached` (sin cupos, o el dueño ya lo usó las veces permitidas) y `not_applicable` (es para otros planes o precios, un monto en otra moneda, un paquete cuando el cupón se limita a planes, o un descuento que dejaría nada por cobrar en un paquete), todos `409`. Un cupón que no se limita a planes ni a precios **sí** descuenta un paquete de créditos, y la compra cobra exactamente lo que dijo la cotización. Ya canjeado, su único uso está tomado y esta ruta responde `limit_reached`: el total del paquete está entonces en `GET /me/credits/packs/:id/quote`. `GET /me/coupons` dice para qué es cada cupón canjeado en `limited_to_plans`: los códigos de sus planes, o `null` para todos los planes y los paquetes. La ruta tiene su propio límite por usuario (30 por minuto, compartido con el canje) y en modo multiempresa necesita `organization.billing`.

**Datos de facturación** (`GET` y `PUT /me/billing_details`): el nombre legal, la identificación fiscal, la dirección (dos líneas, ciudad, estado, código postal, país en ISO 3166-1) y el correo que los recibos muestran como comprador. Pertenecen al dueño (la organización en modo multiempresa, así que necesita `organization.billing`). `PUT` es una actualización parcial: un campo que falta conserva su valor y `""` o `null` lo borra; un campo malo responde `400` con `data.errors`. Cada cambio se audita como `billing_details.updated` con los **nombres** de los campos, nunca sus valores, y la exportación y el borrado de privacidad los incluyen ([Privacidad](privacy.md)). Un recibo que ya se emitió conserva los datos que tenía; solo los siguientes usan los datos nuevos.

Los recibos de cada pago están en la [guía de pagos](payments.md#32-recibos-y-la-configuración-de-la-prueba).

| Archivo | Qué mirar |
|---------|-----------|
| `test/e2e/TrialCardMode.e2e.test.ts` | ambos modos de punta a punta con el proveedor falso: el método guardado sin cobro, el cobro al final, `past_due` ante un rechazo, sin cobro al cancelar, la prueba única por cuenta dueña, el reintento con la misma llave |
| `test/e2e/CouponQuote.e2e.test.ts` | cada `reason`, `redeemed_count` sin cambios, el paquete con y sin un cupón canjeado, el límite de peticiones |
| `test/e2e/BillingDetailsMulti.e2e.test.ts` | los datos, los recibos y la cotización de una organización; el miembro sin `organization.billing` recibe `403`; otra organización nunca los ve |
| `test/e2e/Receipts.e2e.test.ts` | los datos de facturación (actualización parcial, auditoría sin valores) y los recibos |

### 3.3 Las renovaciones: quién cobra y cómo lo sabe el dueño

**Dos formas de renovar, y el dueño siempre sabe cuál.** Un plan recurrente se renueva de una de dos formas, y `GET /me/subscription` dice cuál: `renews_automatically`.

| | Se renueva sola (`renews_automatically: true`) | Se paga a mano (`renews_automatically: false`) |
|---|---|---|
| Quién cobra | el proveedor (una suscripción de Stripe o PayPal) o Tenshi (un método guardado: `stripe`, `tilopay`, `fake`) | el cliente, cada periodo |
| Proveedores | Stripe, PayPal con `RENEWAL: "automatic"`, Tilopay con su tarjeta guardada | PayPal con `RENEWAL: "manual"` (por defecto), transferencias `manual` |
| Antes del fin | un período de 6 meses o más: un aviso `PLANS.AUTO_RENEWAL_NOTICE_DAYS` días antes (por defecto 15). Uno más corto: nada que avisar (el aviso de la prueba sigue aplicando) | un aviso a `PLANS.RENEWAL_NOTICE_DAYS` días (7 por defecto) y un recordatorio el último día |
| Si no se paga | el cobro se reintenta en `PLANS.RETRY_DAYS`, luego `past_due` | `past_due` de inmediato, el aviso «paga para seguir» |
| Después | tras `PLANS.GRACE_DAYS` expira | tras `PLANS.GRACE_DAYS` expira |

**El aviso de pago de cada periodo** (`PLANS.RENEWAL_NOTICE_DAYS`, en vivo, `0` = apagado). El job de las suscripciones busca las suscripciones activas de un precio recurrente de pago que nadie cobra solo y publica el evento `subscription.renewal_due` (el módulo de notificaciones lo convierte en una notificación y un correo con un botón «Pagar ahora» que lleva a `EMAIL.LINKS.BILLING`). Sale **una vez** cuando faltan `PLANS.RENEWAL_NOTICE_DAYS` días para el fin y **una vez más** el último día (las últimas 24 horas); cada uno se reclama una sola vez por fin de periodo (`renewal_notified_for`, `renewal_reminded_for`), así que dos corridas del job, o un job caído un día, nunca lo envían dos veces, y una renovación (un fin nuevo) empieza de nuevo. Un job que corre tarde (ya es el último día) envía solo el recordatorio. Una suscripción marcada para terminar al fin del periodo no recibe aviso. El monto es el precio siguiente menos el cupón y el crédito del dueño. Cuando eso es 0, el aviso no pide nada: dice que el plan se renueva solo y que no hay nada que pagar, sin botón (mira [3.15](#315-el-dinero-cuadra-siempre)). `GET /me/subscription` muestra cuándo sale el aviso como `renewal_notice_at` (`null` cuando se renueva sola, termina al fin del periodo, o el aviso está apagado).

*Ejemplo, con los valores por defecto.* Un plan que se paga a mano termina el **30 de junio**. El **23 de junio** el dueño recibe «Paga tu plan pro antes del 30 de junio» y, si no hay pago, cuando faltan menos de 24 horas (durante el **29 de junio**) «Último día para pagar tu plan». Si nadie paga, el periodo termina y la suscripción pasa a `past_due` con el aviso «Tu periodo terminó: paga para seguir con pro» (dice que el plan sigue funcionando hasta el **3 de julio**, el fin de los días de gracia); el dueño todavía puede pagar hasta entonces, y el **3 de julio** expira. Una tarjeta que cobra Tenshi o el proveedor no tiene nada de esto: se cobra el **30 de junio**, un rechazo da `past_due`, y los reintentos de `PLANS.RETRY_DAYS` corren el 1 y el 2 de julio (los reintentos de una suscripción que renueva el proveedor son los del proveedor).

**Pagar antes del fin** (`POST /me/subscription/renew`, encabezado `Idempotency-Key`, el mismo cuerpo de una compra sin el plan: `provider`, `flow`, `payment_method_token`, `manual_method`, `coupon_code`). Paga un periodo más de la suscripción **actual** (la web no envía plan ni precio) por lo que dijo el aviso y muestra `subscription.next_charge` (3.7), y lo agrega **desde el fin actual, nunca desde ahora**, así que pagar el 23 de junio un plan que termina el 30 hace que el periodo siguiente corra del 30 de junio al 30 de julio y no se pierde nada. También funciona mientras la suscripción está `past_due` (los días de gracia): vuelve a `active`. Respuestas: `404` sin suscripción y `400` cuando el proveedor ya la renueva solo (una suscripción del proveedor que no está marcada para cancelar). Pagar con un método que Tenshi puede cobrar lo guarda, y desde entonces el plan se renueva solo.

**Cancelar y reanudar llegan al proveedor en toda suscripción que el proveedor renueva**, no solo en una prueba. Antes de 2.1 cancelar una suscripción activa de Stripe dejaba a Stripe cobrando; ahora:

- *Stripe*: cancelar le pide a Stripe cancelar **al fin del periodo** (el acceso sigue), reanudar lo deshace, y cuando el periodo termina la suscripción termina aquí y también se termina en Stripe (por si su cancelación no llegó).
- *PayPal (automatic)*: PayPal solo puede cancelar **de inmediato**; el acceso sigue hasta que el periodo termina y Tenshi olvida el vínculo. PayPal no puede deshacerlo: **reanudar** conserva el plan, y desde entonces el plan se paga a mano (aplica el aviso de pago).
- Un proveedor que no contesta al reanudar no cambia nada aquí y la respuesta es `502`; se intenta de nuevo. Uno que contesta que ya no puede seguir le deja la renovación a Tenshi, y uno caído nunca impide cancelar ([3.15](#315-el-dinero-cuadra-siempre)).

**El primer cobro de una suscripción de PayPal no es una renovación.** Una suscripción de PayPal sin prueba cobra en el momento en que el cliente la aprueba, y PayPal avisa con el mismo evento que usa en cada renovación. Ese cobro es el que abrió el periodo, así que no renueva nada: mientras una suscripción activa está en la primera mitad de su periodo, un evento que el adaptador marca como posible apertura se ignora (Stripe y el proveedor falso no marcan nada, así que se comportan como antes).

**Verlo en las respuestas.** `GET /plans` lista, por cada proveedor de pago, `renews_automatically` (un plan recurrente comprado con él se renueva solo) y `saves_card_for_trial` (puede guardar la tarjeta de una prueba gratis) para que la web lo diga antes del checkout. `GET /app/capabilities` agrega `billing.renewal_notice_days` y `billing.paypal_renewal`.

*¿Cuál elijo con PayPal?*

| Si... | Elige |
|-------|-------|
| Quieres que el cliente decida cada periodo y no quieres depender de planes de PayPal | `"manual"` |
| No quieres guardar una tarjeta ni un plan de facturación por precio en PayPal | `"manual"` |
| Vendes donde la gente prefiere pagar cada vez (un aviso y un clic) | `"manual"` |
| Quieres la menor fricción y más renovaciones, y un plan mensual que el cliente olvida | `"automatic"` |
| Puedes crear un plan de PayPal por precio (`PROVIDER_PRICE_IDS.PAYPAL`) | `"automatic"` |

Los dos son estándar de la industria. Con `"manual"` algunos clientes olvidan pagar y se van (para eso existen el aviso y los días de gracia); con `"automatic"` PayPal hace el cobro y necesitas un plan de PayPal por precio. Cambiar el ajuste solo cambia las compras hechas después.

| Archivo | Qué mirar |
|---------|-----------|
| `test/e2e/RenewalNotices.e2e.test.ts` | el aviso y el recordatorio una vez cada uno, pagar antes desde el fin, `past_due` con el texto «paga para seguir», cancelar y reanudar con Stripe y PayPal, el primer cobro de PayPal, la tarjeta de Tilopay (guardar, cobrar, renovar, rechazo, borrar) |
| `test/unit/TilopayProvider.test.ts`, `test/unit/PayPalProvider.test.ts` | las peticiones de la tarjeta guardada y de `RENEWAL`, contra un doble de fetch |

### 3.4 Una bajada de plan que espera, la tarjeta guardada y por qué cancela el dueño

Cuatro cosas que la web necesita para la página de la suscripción, más el motivo de una baja.

**La baja de plan que espera, y cómo deshacerla.** Bajar de plan no se aplica de inmediato: espera al fin del periodo pagado (`PLANS.DOWNGRADE_AT_PERIOD_END`, por defecto `true`), así el cliente conserva lo que pagó. `GET /me/subscription` la muestra en `subscription.scheduled_change`:

```json
{ "price_id": 11, "plan_code": "starter", "plan_name": "Starter", "quantity": null, "amount": 300, "amount_display": "3.00",
  "currency": "USD", "interval": "month", "applies_at": "2027-01-01T09:00:00.000Z" }
```

(`quantity` es la cantidad de asientos que tendrá, en un plan que se paga por asiento; `amount` es entonces el total de todos, mira [3.12](#312-cobro-por-asiento).)

Es `null` cuando nada espera, cuando `PLANS.DOWNGRADE_AT_PERIOD_END` es `false` (la baja se aplica en el acto, con su crédito prorrateado, así que no hay nada que esperar) y mientras la suscripción está marcada para terminar al fin del periodo (ese fin la termina, así que la baja nunca se aplicaría; si el dueño la reanuda, vuelve a aparecer). `POST /me/subscription/change/cancel` (sin cuerpo, sin pago) la deshace: la suscripción conserva el precio en que está, la renovación cobra ese precio y la fila del cambio queda `canceled`. Sin un cambio que espere responde `409` con `data.reason: "no_scheduled_change"` (así un reintento tras un corte es inofensivo). Multiempresa: pide `organization.billing`. Queda en la auditoría como `subscription.change_canceled`. Antes, volver al precio actual se rechazaba (`400`), así que una baja no se podía retirar.

*Ejemplo.* Una suscripción a **Pro** (7.00 USD) renueva el **1 de enero**. El **10 de diciembre** el dueño cambia a **Starter** (3.00 USD): la respuesta dice `status: "scheduled"` y `GET /me/subscription` muestra `scheduled_change.applies_at: "2027-01-01..."` y `amount: 300`. El **20 de diciembre** se arrepiente y llama a `POST /me/subscription/change/cancel`: `scheduled_change` queda en `null`. El **1 de enero** la renovación cobra **7.00**, el precio de Pro. Si no hubiera hecho nada, el 1 de enero habría cobrado **3.00** y el plan sería Starter. Mostrar el cambio que espera y dejar que el cliente lo deshaga es estándar en la facturación de SaaS (las programaciones de suscripción de Stripe y los portales de cliente de casi todos los proveedores lo hacen).

**La tarjeta guardada.** `subscription.payment_method` es `{ "type": "card", "brand": "visa", "last4": "4242" }` o `null`: la tarjeta que pagó la suscripción por última vez (la guardada en una prueba, un plan, una renovación o una mejora) y **solo** lo que el proveedor de pagos dijo, nunca más (ni vencimiento, ni nombre, ni número). El proveedor falso lo dice para su tarjeta de prueba, Tilopay para la tarjeta que guardó (su retorno trae la marca y los últimos cuatro dígitos), y desde la 2.1 también Stripe y PayPal; la billetera de PayPal es `{ "type": "wallet", "brand": "paypal", "last4": null }` (una pantalla no debe mostrar «null»). `null` es normal: una transferencia, un proveedor que no dice nada, o una suscripción que nadie pagó (la dio un admin). Una pantalla muestra «Visa terminada en 4242» cuando está y nada cuando no. Mostrar la marca y los cuatro últimos dígitos es estándar (todo checkout y portal de cliente lo hace) y es lo único que las reglas PCI permiten guardar.

**El precio en el que está.** `subscription.price` es el precio en el que está la suscripción: `{ "price_id": 12, "amount": 19000, "amount_display": "190.00", "per_seat": false, "total": 19000, "total_display": "190.00", "currency": "USD", "type": "recurring", "interval": "year", "interval_count": 1 }`, o `null` para un plan que asignó un admin sin precio (o un precio que ya no existe). `total` es lo que cuesta todo el periodo: lo mismo que `amount`, o `amount × asientos` cuando el precio es por asiento. Es el precio del periodo en el que está el dueño; lo que cobra el próximo pago (con la bajada programada, el cupón y el crédito) es `subscription.next_charge` (3.7). Úsalo, **no** `plan`, para mostrar «Paga 190.00 cada año»: `plan` en la misma respuesta es el plan como lo vende `GET /plans`, con su **primer** precio, así que una suscripción anual de un plan que se vende primero mensual mostraría ahí el monto mensual. *Ejemplo.* Pro se vende a 19.00 al mes y 190.00 al año; un cliente en el precio anual abre «Pagar ahora»: `plan.price` es `1900`, `subscription.price.amount` es `19000` y la renovación cobra 190.00.

**¿Le queda la prueba gratis?** `GET /me/subscription` trae `trial_available` junto a `plan` y `subscription`. Es `true` cuando el dueño nunca tuvo una prueba gratis (con `PLANS.TRIAL_PER_OWNER_ACCOUNT`, tampoco ninguna empresa de su cuenta) y no tiene suscripción actual; así un plan con prueba la empezaría, y la web puede decir «Pruébalo gratis» en vez de mostrar un precio. Usa la misma comprobación que la compra (`hasHadTrial`), así que lo que la web muestra es lo que pasa. No mira el plan: si un plan ofrece prueba lo dice `trial_days` en `GET /plans`.

**Por qué el dueño se da de baja.** `POST /me/subscription/cancel` acepta un cuerpo, siempre opcional: `{ "reason": "too_expensive", "comment": "..." }`. `reason` es uno de `too_expensive`, `missing_features`, `not_using`, `switching`, `other`; cualquier otro valor es un `400` que nombra el campo (`data.errors[0].field: "reason"`). `comment` es texto libre, sin espacios a los lados y cortado a 500 caracteres. Ambos viajan en el evento `subscription.canceled` (así los tienen la auditoría y los webhooks) y no se guarda nada en la suscripción. Sin cuerpo funciona como antes. Preguntar por qué se va un cliente es estándar en SaaS (así se aprende por qué se pierden).

**`POST /me/subscription` está tipado.** Su cuerpo ahora dice lo que el código ya leía: `price_id` (uno de los precios activos del plan, por ejemplo el anual) y `coupon_code` (se canjea con la petición), junto a `plan_code`, `provider`, `flow`, `payment_method_token` y `manual_method`.

**Las suscripciones de la plataforma, en una app multiempresa.** `GET /subscriptions`, `POST /subscriptions` y `PUT /subscriptions/{id}` (módulo `SUBSCRIPTION`) solo veían la empresa activa de quien llamaba, así que la plataforma no podía darle un plan a la empresa que eligiera. Ahora son rutas **de la plataforma**: el **super admin**, y quien actúa fuera de toda empresa (sin empresa activa en el token) con un rol de plataforma que tenga el permiso, llegan a las suscripciones de **todas** las empresas (como la consola de empresas). Quien actúa **dentro** de una empresa con un rol de empresa (su admin, una copia de un rol, cualquiera) recibe `403`, aunque una base vieja aún tenga la concesión. En modo single nada cambia.

**Arreglo de seguridad.** Antes `subscription.*` era un permiso de alcance organización, así que el admin de una empresa podía regalarse un plan pagado sin pagar (`POST /subscriptions` a su propia empresa) o alargarse el periodo (`PUT`). Regalar o alargar un plan es un poder de la plataforma, nunca de una empresa: `subscription.create`, `subscription.update` y `subscription.get_all` ahora son `scope: "platform"`. Una base nueva en multiempresa no se los da al admin, y el editor de roles de una empresa no puede repartirlos. Base vieja: el arranque actualiza el alcance del permiso y su aviso (`adminRoleProblems`) pide correr `npm run tenancy:to-multi`, que le quita al admin lo de plataforma; mientras tanto la ruta igual responde `403` a quien esté dentro de una empresa. Es lo estándar: lo que mueve dinero o el plan de otros inquilinos es del operador de la plataforma.

- `GET /subscriptions` conserva `user_id`, `status`, `plan_code` y la paginación, y suma `organization_id` y `q` (un texto buscado en el nombre de la empresa y en el nombre y correo de su dueño; las mismas reglas de texto que la búsqueda de miembros: `%` y `_` no son comodines, 200 caracteres como máximo). Cada fila suma `organization_id` y `organization_name` (`null` en modo single), `owner` (`{ id, first_name, last_name, email }`: el dueño de la empresa, el usuario en modo single) y `plan_name`. Se leen en consultas agrupadas para toda la página, nunca una por fila.
- `POST /subscriptions` en modo multiempresa recibe `{ organization_id, plan_code, current_period_end? }` y le da el plan a **esa** empresa; su dueño queda registrado como el pagador (`user_id`). Sin `organization_id` es un `400 invalid_request` que nombra el campo, nunca la empresa activa de quien llama. Una empresa que no existe es `404`, una cerrada `409` con `reason: "organization_closed"`. En modo single el cuerpo es `{ user_id, plan_code, current_period_end? }`, como antes.
- `PUT /subscriptions/{id}` cambia la suscripción de cualquier empresa para la plataforma. `plan_code` y `quantity` son solo para una **de cortesía** (su precio va con el plan). En una pagada responden `409` con `data: { reason: "paid_subscription", errors: [{ field, code }] }` y no se guarda nada: su renovación cobraría el precio viejo por otro plan. La cambia su dueño (`POST /me/subscription/change`, `/me/subscription/seats`), o la plataforma da un plan de cortesía (`POST /subscriptions`), que termina la pagada. Las fechas, `cancel_at_period_end` y `status` funcionan en las dos.
- Auditoría: todo lo que el super admin hace a una empresa que no es su empresa activa lleva `via: "platform"` en el evento (`subscription.activated`, `subscription.canceled`, `subscription.expired` y el nuevo `subscription.updated`, que lista los nombres de los campos que un admin cambió a mano). La auditoría de seguridad también escribe `tenant.bypassed` cada vez que el super admin cruza entre empresas.

*Ejemplo.* El super admin, sin empresa activa, abre la lista de suscripciones con `?q=acme` y ve todas las empresas cuyo nombre o dueño coincide; le da el plan **Pro** a la empresa `0b9c...` con `POST /subscriptions { "organization_id": "0b9c...", "plan_code": "pro" }`; esa empresa, y no otra, tiene Pro desde ese momento, y su dueño aparece como el pagador.

| Archivo | Qué mirar |
|---------|-----------|
| `test/e2e/BillingMulti.e2e.test.ts` | el super admin entre empresas, un rol que no es super admin limitado a su empresa, el regalo a la empresa elegida, `400` sin `organization_id`, `409` para una cerrada, los filtros, `trial_available` con `TRIAL_PER_OWNER_ACCOUNT` |
| `test/e2e/BillingPlans.e2e.test.ts` | `scheduled_change`, deshacerlo, la renovación tras deshacerlo, `payment_method`, `trial_available`, el motivo de una baja en la auditoría |

### 3.5 El plan elegido antes de pagar

**El plan elegido antes de pagar (`plan_intent`).** Un visitante elige un plan en la página de precios, se registra y solo después paga. Para no perder la elección, la persona (no la empresa: existe antes que cualquier empresa) tiene como máximo una elección recordada.

| Ruta | Qué hace |
|------|----------|
| `POST /auth/register` con `plan_intent: { plan_code, price_id?, quantity? }` | La guarda después de confirmar el registro. Una inválida se ignora y se registra en el log; el registro siempre sale bien. |
| `PUT /me/plan_intent` `{ plan_code, price_id?, quantity? }` | La guarda o la reemplaza (reinicia su tiempo). `quantity` son los asientos de un precio por asiento. `400` con `data.errors` (`plan_code` o `price_id`: `required`, `not_found`, `invalid`; `quantity`: `invalid` si el precio no es por asiento, `out_of_range`) cuando no es válida. |
| `DELETE /me/plan_intent` | La quita. Siempre `200` con `{ "removed": true | false }`. |
| `GET /me/context` | `plan_intent: null | { plan_code, price_id, quantity, plan_name, created_date, has_plan }`. `has_plan` es `true` cuando quien paga en esta sesión ya tiene un plan (comprado, en prueba o dado por un admin): la elección es entonces solo una idea, y la web no manda a la persona a elegir un plan cada vez que entra. |

Válida significa: el plan existe, está `active` y es público, y el precio (si se envía) es un precio activo de **ese** plan. Vive `PLANS.INTENT_TTL_DAYS` días (por defecto 7); luego al leerla responde `null` y la borra (cada escritura también limpia las filas vencidas, así que no hace falta un job). Se quita cuando nace una suscripción de la persona (de pago o de prueba) y cuando la persona cambia de plan. Recordar el plan a lo largo del registro es **estándar de la industria**.

**`trial: true` nunca es un cobro.** La página de precios tiene un botón «Empezar prueba gratis» y otro «Suscribirme»; el primero no debe terminar en un pago si la prueba no está disponible. `POST /me/subscription` acepta `trial?: boolean`:

- `trial: true` y hay prueba disponible: empieza como siempre (modo `start`, estado `trialing`, sin pago).
- `trial: true` y no hay ninguna (ya se usó, o el precio no tiene): `409` con `data.reason: "trial_not_available"`. **No se crea ningún pago y no se canjea ningún cupón.**
- La misma petición otra vez con la misma `Idempotency-Key` mientras la prueba corre responde la prueba de nuevo (`200`), nunca una segunda.
- Sin `trial` (o `false`) nada cambia. `trial` forma parte de la huella de idempotencia: la misma llave con otro `trial` es un conflicto.

Decirle al servidor lo que quisiste, en vez de dejar que lo adivine por el estado, es la **práctica común** para botones que pueden costar dinero.

### 3.6 Lo que el proveedor renueva solo

- **Una suscripción que renueva el proveedor por su cuenta** (Stripe, PayPal «automatic») ahora se pausa en el proveedor mientras la empresa está suspendida, se reanuda (o se termina, en PayPal) al reactivarla y se termina cuando la empresa se cierra. El job de mantenimiento termina lo que un proveedor que falló no hizo (`subscriptions.provider_paused_at`; el job responde `providerSynced`). Evento `subscription.provider_changed`, auditado.
- **Un cambio de plan** con Tilopay se cobra con la tarjeta guardada; con Stripe la suscripción cambia de precio para que su próxima factura sea el precio elegido (una subida después de pagar la diferencia, con el próximo cobro movido al fin del periodo nuevo; una bajada al programarla; y de vuelta si la bajada se deshace), o se termina si cambia el intervalo; con PayPal «automatic» la suscripción de PayPal se termina y Tenshi renueva a mano (el aviso para pagar cada periodo). El proveedor nunca sigue cobrando un precio que el cliente no eligió. `POST /me/subscription/change` tiene el mismo cuerpo y las mismas reglas de `Idempotency-Key`; su `next_action` es `none` cuando no se cobra nada ahora.
- **`subscription.payment_method`** ahora se llena con Stripe y PayPal y trae `type` (`"card"` o `"wallet"`); `last4` es `null` en la billetera de PayPal.
- **`GET /plans`** trae `public_config` de cada proveedor (la llave publicable de Stripe, el client id de PayPal).

Los detalles, la tabla de lo que hace cada proveedor y las razones: [Pagos 3.4](payments.md#34-pausar-terminar-y-cambiar-en-el-proveedor-y-qué-recibe-el-front-end) y la [ADR 0027](../adr/0027-pause-and-end-subscriptions-at-the-provider.md).

### 3.7 Pagar el próximo periodo, y el próximo cobro

**Pagar el próximo periodo: cobra lo que dijo el aviso.** Hasta ahora `POST /me/subscription/renew` cobraba el precio actual: a un cliente al que le decían «paga 10.00» le cobraban 20.00. Ahora una sola función (`nextChargeOf`) responde «¿cuánto cuesta el próximo periodo?» para el aviso (`subscription.renewal_due`), el cobro que hace Tenshi solo, `/renew` y `subscription.next_charge`: el precio siguiente (la bajada programada, si hay), menos el cupón, menos el crédito del dueño (`total = max(0, amount - discount - credit)`). `/renew` cobra `total`, con `discount_amount = discount`; un total de 0 (un cupón de 100 %, o un crédito que lo cubre todo) renueva sin pago y gasta solo el crédito que usó. `/renew` pide `Idempotency-Key`: la misma llave cobra una vez, y la misma llave con otro cuerpo es `422`.

**`subscription.next_charge`** en `GET /me/subscription`: `{ price_id, plan_code, amount, discount, credit, total, total_display, currency, interval, interval_count, charged_by }`, los mismos números que cobrará `/renew`. Es `null` cuando no hay próximo cobro: la suscripción termina al fin del periodo, el precio es vitalicio o no hay precio. Desde la 2.1 también viene cuando renueva el proveedor (mira [3.15](#315-el-dinero-cuadra-siempre)): `charged_by` dice quién lo cobra. Una pantalla muestra «Paga 10.00» con `total_display` y la línea «20.00 - 5.00 cupón - 3.00 crédito» con `amount`, `discount` y `credit`.

*Ejemplo.* Un cliente está en **Pro** (20.00 al mes, el periodo termina el 30 de junio) y programó una bajada a **Basic** (10.00). El 23 de junio `next_charge` dice `plan_code: "basic"`, `total: 1000`, y el aviso dice 10.00. Pagar el 23 de junio cobra **10.00** (no 20.00). El cliente **conserva Pro hasta el 30 de junio** (`plan_code` y `price` no cambian; `scheduled_change.applies_at` es el 30 de junio); el periodo pagado empieza el 30 de junio. El 30 de junio el job aplica la bajada: sin cobro, plan Basic, los créditos de Basic una sola vez. Lo mismo pasa cuando la bajada es al **mismo plan con otro intervalo** (Pro mensual a Pro anual): cobra el precio anual y Pro sigue mensual hasta el 30 de junio. Deshacer una bajada que ya se pagó responde `409` con `data.reason: "next_period_paid"` (el plan y el precio pagado quedarían separados); una bajada programada **después** de pagar espera el fin nuevo y se puede deshacer.

**Cambiar de plan «ahora» cuando el próximo periodo ya está pagado.** El crédito es exacto: lo que queda del periodo en curso más todo el periodo pagado (nada de lo que el cliente pagó y no usó se pierde). Si el periodo en curso no está registrado con exactitud (una suscripción vieja cambiada a mano), la cotización y el cambio responden `409` con `reason: "next_period_paid"` y no se cobra nada: cambia de plan cuando empiece el periodo pagado.

**Un cobro de 0 responde a su Idempotency-Key.** Un cobro de 0 no tiene fila de pago, así que no había con qué responder una petición repetida: la misma llave otra vez, ya gastado el crédito, habría arrancado un pago de verdad, y con un cupón de 100 % para siempre habría renovado otro periodo gratis. Ahora todo cobro de 0 (`POST /me/subscription/renew`, `POST /me/subscription` con un cupón de 100 % y la renovación que Tenshi hace sola) escribe una fila en `subscription_free_charges`, en la **misma transacción** que renueva, y **primero**: el índice único de `idempotency_key` decide cuál de dos peticiones con la misma llave gana, y la otra responde la primera. La llave es `<userId>:<Idempotency-Key>` para una petición (igual que los pagos) y `renewal:<subscriptionId>:<current_period_end>` para el job, así que dos corridas del job renuevan una vez. La fila guarda el usuario, el plan, el precio de lista (`amount`), lo que quitó el cupón (`discount`), lo que dio el saldo (`credit`), el hash de la petición y el periodo que pagó. Antes de calcular nada, la misma llave otra vez responde `200` `SUBSCRIPTION_STARTED_FREE` con la suscripción como está y no aplica nada; la misma llave con otro cuerpo es `422` `idempotency_key_reused` (el hash es de lo que envió el cliente, como en los pagos). Una llave que ya tiene un **pago** sigue como antes. `POST /me/subscription` ahora exige el encabezado cuando el cobro es 0 (es un cobro). Stripe guarda la respuesta de cada Idempotency-Key y los cobros de 0 quedan como facturas de 0: es la misma idea.

**Un periodo empieza cuando llega su fecha, nunca al pagarlo.** Pagar antes del fin (`/renew`) mueve la ventana de la suscripción al periodo pagado, que empieza donde termina el que está en curso. Ese periodo recibe su fila en `subscription_periods` y su evento `billing.period_started` (los créditos del plan) **cuando llega su fecha**: un paso de mantenimiento del job `tenshi:subscriptions` arranca cada suscripción activa cuyo periodo actual ya empezó y no tiene fila, con la fila de la suscripción bloqueada y la llave única (suscripción, inicio), así que dos corridas hacen un solo arranque (cuenta en `periodsStarted` del resultado). Antes, los créditos del próximo periodo llegaban al momento del pago, y un cliente que luego cambiaba de plan «ahora» (el periodo pagado vuelve como crédito) se quedaba con los créditos **y** con el dinero. Una bajada pagada sigue arrancando por su propio paso (necesita que el plan cambie primero). Que las cuotas y los créditos se renueven al empezar el ciclo, no al pagarlo, es lo que hacen Stripe y casi todo SaaS.

*Ejemplo.* El 23 de junio un cliente en Pro (periodo del 1 al 30 de junio) paga julio por adelantado. No se escribe nada en `subscription_periods` y no se dan créditos. El 30 de junio el job arranca julio: una fila, un `billing.period_started`, los créditos de Pro. Si el cliente sube de plan el 25 de junio, julio nunca empieza: el mes pagado vuelve como crédito y no existe fila de él.

**¿Cuál elijo? (¿cuándo debe una pantalla ofrecer «pagar ahora»?)** Muéstralo cuando `renews_automatically` es `false` y `next_charge` no es `null`: el cliente paga a mano y conoces el monto exacto. Con una tarjeta guardada o una suscripción del proveedor el plan se renueva solo y `next_charge` solo informa («tu próximo cobro es de 10.00 el 30 de junio»). La misma regla en un campo: ofrece pagar cuando `next_charge.charged_by` es `customer` (nunca con `none`: no hay nada que pagar). Pagar antes es lo que hace el portal de clientes de Stripe y casi todo botón «pagar factura ahora» de un SaaS, y agregar el periodo pagado desde el fin (no desde ahora) es el estándar de la industria: nadie pierde días.

**OpenAPI.** Los cuerpos de `POST /me/subscription/change` (`price_id` es un entero; `provider`, `flow`, `payment_method_token`, `manual_method`), `POST /privacy/consents/batch` (`{ consents: [{ type, version }] }`, de 1 a 20, todos o ninguno) y la administración de planes, precios y cupones están descritos; `nullable` (OpenAPI 3.0) se reemplazó en todas partes por `type: [..., "null"]` (3.1), por ejemplo `billing.paypal_renewal` de `GET /app/capabilities`.

| Archivo | Qué mirar |
|---------|-----------|
| `test/unit/NextCharge.test.ts` | el próximo cobro con cupón, crédito, bajada programada, un cupón de 100 % y un crédito que lo cubre todo; el crédito de un cambio con el próximo periodo pagado en los bordes del periodo |
| `test/e2e/BillingFreeCharges.e2e.test.ts` | un cobro de 0 responde a su llave (crédito que lo cubre todo, un cupón de 100 % para siempre, otro cuerpo es `422`, dos peticiones a la vez, `subscribe` con un cupón de 100 %, el job dos veces), un periodo pagado por adelantado empieza una vez en su fecha, y un cambio «ahora» no deja fila del periodo que nunca empezó |
| `test/e2e/BillingPayAhead.e2e.test.ts` | pagar antes con una bajada programada (otro plan y otro intervalo), el job que la aplica una vez, `409 next_period_paid`, `/renew` igual al aviso, `next_charge` en cada caso, una llave repetida, el cambio «ahora» con el próximo periodo pagado, y que un cuerpo conforme al esquema no es un `400` |

Razones y alternativas: [ADR 0028](../adr/0028-one-next-charge-and-the-paid-next-period.md).

### 3.8 Métricas de negocio

**El motivo de una cancelación se guarda.** `POST /me/subscription/cancel { reason?, comment? }` mandaba el motivo solo al evento y a la auditoría, así que nadie podía contarlo. Ahora también se escribe en la suscripción (`cancel_reason`, `cancel_comment`, migración `SubscriptionCancelReason`, nulo en lo que se canceló antes). Un resume borra los dos en la fila (el evento y la auditoría guardan la historia). Cuando la **plataforma** termina una suscripción escribe su propio motivo: `organization_closed` (se cerró la empresa, al final del periodo o ya), `admin` (un admin la canceló, la dejó para terminar o la reemplazó asignando un plan), `plan_replaced` (el pago de otro plan la reemplazó; la nueva suscripción guarda `replaces_subscription_id`) y `provider_canceled` (Stripe o PayPal la terminó). Lo que eligió el dueño nunca se reemplaza por uno de estos.

**Una sola lista de motivos.** La única lista es `CANCEL_REASONS` (`too_expensive`, `missing_features`, `not_using`, `switching`, `other`). Nadie leía la lista `SUBSCRIPTION_CANCEL_REASON` del UDC (cuatro filas con otros nombres, sin `switching`), así que se quitó: el seed ya no la escribe y billing ya no declara el tipo UDC (las filas que ya estén en una base no se borran). El formulario de cancelar lee la lista de `GET /app/capabilities` en `billing.cancel_reasons` (es `null` con el módulo apagado, como el resto de `billing`).

**`GET /subscriptions/metrics?from=&to=&mrr_past_due=`** es solo de la plataforma: el permiso `subscription.metrics_read` (alcance `platform`, el admin lo recibe; se asigna a un rol para compartirlo) y, en modo multiempresa, ningún rol de empresa: quien actúa dentro de una empresa recibe `403`, su admin también. Está aparte de `subscription.get_all` porque listar suscripciones no necesita mostrar los ingresos. Los montos son unidades menores **por moneda** (`{ "USD": 12000, "CRC": 450000 }`): nunca se suman montos de monedas distintas, y el plan y la serie también van por moneda. `from` y `to` son ISO 8601 (una fecha sola es el día completo en UTC, así que `to=2026-12-31` incluye el 31); por defecto son los últimos 30 días y el rango máximo es 366 días (`400` con el nombre del campo). La respuesta se guarda 60 segundos cuando el módulo `cache` está activo. Todo se cuenta en la base con `GROUP BY` y `SUM`; las únicas filas que se leen una a una son las suscripciones cuyo dueño tiene un cupón, porque su descuento es la regla de `CouponService.discountFor` (la misma función que usa la renovación; no se copia).

*Qué cuenta cada conteo.* Cada dueño tiene como máximo una suscripción vigente, así que los conteos son por **empresa** en modo multiempresa y por **cuenta** en modo single (`counted_by`). Una suscripción de una empresa suspendida (`paused`) está solo en `paused`.

| Métrica | Definición |
|---------|------------|
| `mrr` | Ingreso mensual recurrente **ahora**, por moneda: la suma, sobre cada suscripción `active` (y cada `past_due` que aún está dentro de `PLANS.GRACE_DAYS`, salvo con `mrr_past_due=exclude`), del **precio en el que está ahora** menos el **descuento recurrente** del cupón de su dueño, **normalizado a un mes**: mes / cantidad; año / (12 x cantidad); semana x 52 / (12 x cantidad); día x 365 / (12 x cantidad). Nunca se resta `credit_balance` (un saldo que se usa una vez, no un ingreso que se repite). Un precio por asiento cuenta por los asientos que se pagan ahora. Una bajada programada cuenta cuando se aplica, no antes. Sin pruebas, sin empresas pausadas, sin precios vitalicios ni prepagados (no se renuevan). Un cupón `once` no es un descuento recurrente: el MRR conserva el precio completo; `repeating` y `forever` se restan. Una suscripción marcada para terminar al final del periodo todavía paga hasta entonces, así que está en el MRR. Usa `nextChargeOf` (el próximo cobro) con el precio programado y el crédito aparte. Cada plan se redondea una vez y el total de una moneda es la suma de sus planes. |
| `arr` | `mrr` x 12. |
| `counts` | `active`, `trialing`, `past_due` (sin pausadas), `cancel_scheduled` (`cancel_at_period_end`, también contada en su estado) y `paused`. |
| `complimentary_active` | Los planes de cortesía activos ahora, sin pausar (ver [3.11](#311-planes-de-cortesía-y-los-correos-de-cobro)). No están en ninguna otra métrica: ni en `counts`, `plans`, `mrr`, `new_subscriptions` ni en el churn. |
| `plans` | Por plan: `subscribers` (activas y `past_due`, sin pausadas), los `paid_seats` de las que pagan por asiento y su `mrr`. |
| `paid_seats` | Cuántos asientos se están pagando ahora: la suma de los asientos de las suscripciones activas y `past_due` en un plan que se paga por asiento, sin pausadas. Una cortesía con asientos no cuenta. `0` cuando ningún plan es por asiento. |
| `new_subscriptions` | **Suscripciones pagadas nuevas** que empezaron en el rango: no una que empezó como prueba gratis (eso es `trials_started`, y `trials_converted` cuando paga) y no una que **reemplaza a otra** porque su dueño compró otro plan (`replaces_subscription_id`). Los **clientes nuevos que pagan en el rango** son `new_subscriptions + trials_converted`. |
| `trials_started` | Pruebas gratis que empezaron en el rango. |
| `trials_converted` | Pruebas gratis cuyo **primer periodo pagado empezó** en el rango: el inicio de la segunda fila de `subscription_periods` de la suscripción. Un periodo pagado por adelantado cuenta en su fecha, nunca cuando se paga. Una prueba que pasó a pago con un **cobro de 0** (un cupón de 100 % o un crédito que lo cubre) **también está convertida**: ese cobro no tiene fila en `payments` pero sí empieza un periodo. |
| `conversion_rate` | `trials_converted / trials_started` del rango (4 decimales); `null` si no empezó ninguna prueba. Es una razón del rango, no de una cohorte: con un rango corto puede pasar de 1. |
| `churned` | Suscripciones que **terminaron** (`canceled` o `expired`) en el rango. No son churn: una prueba gratis que terminó sin pagar nunca (una prueba que se perdió) y una suscripción que terminó como `plan_replaced` (el cliente sigue, con otro plan). `admin`, `organization_closed` y `provider_canceled` sí cuentan. |
| `churned_by_reason` | `churned` por motivo, que suma lo mismo: los cinco del dueño, los tres de la plataforma (`organization_closed`, `admin`, `provider_canceled`; `plan_replaced` no es una llave), `unknown` (cancelada sin motivo), `expired_unpaid` (venció tras fallar la renovación) y `expired` (una suscripción prepagada o vitalicia cuyos periodos pagados terminaron). |
| `churn_rate` | `churned / active_at_start` (4 decimales); `null` si no había ninguna. `active_at_start` son las suscripciones **que pagaban** en el primer momento del rango: creadas antes, no terminadas antes y que no estaban en prueba entonces. Una prueba pagada por adelantado no se cuenta antes de que empiece su periodo pagado (el `current_period_start` de una suscripción pagada por adelantado puede estar en el futuro, así que se usa el inicio de los periodos). |
| `revenue` | Lo cobrado con éxito en el rango (`payments` `succeeded`, `partially_refunded` y `refunded`, por `succeeded_at`) **menos** lo reembolsado en él (`refunds` `succeeded`, por `created_date`), por moneda: planes **y paquetes de crédito** (es lo cobrado). Un cobro de 0 no tiene pago y suma 0. Vacío cuando el módulo `payments` está apagado. |
| `series` | Los últimos 12 meses calendario del reloj del servidor, el actual incluido: `new`, `churned` y `revenue` de cada uno. El MRR de un mes pasado **no** se da: los periodos no guardan el cupón ni el crédito de ese momento, y un número inventado es peor que ninguno. |

**¿Son las definiciones estándar?** Sí en lo principal: el MRR es el valor normalizado a un mes de las suscripciones activas y en mora, sin pruebas ni planes gratis, y los descuentos son una opción, como en el análisis de Stripe Billing (<https://docs.stripe.com/billing/subscriptions/analytics>, leído el 2026-12-07; su ejemplo: 100 x 100 USD al mes + 50 x (600 USD / 12) = 12 500 USD). Dos diferencias: Stripe divide el churn de 30 días entre los suscriptores del inicio **más** los nuevos, y su conversión de pruebas es «convertidas en 30 días / terminadas en 30 días»; aquí la base del churn son los suscriptores del inicio (la definición que dan la mayoría de los paneles) y la conversión es por pruebas empezadas, porque el rango lo eliges tú. El ARR como MRR x 12 es el atajo habitual.

**¿Cuál elijo?** *¿Cuento los días de gracia en el MRR?* Por defecto (`mrr_past_due=include`) se cuenta una suscripción `past_due` mientras sigue funcionando: el cliente aún puede pagar, y Stripe también cuenta `past_due`. Usa `exclude` para la vista conservadora (solo lo que se ha pagado). *¿Qué base uso para la tasa de churn?* Por defecto, los suscriptores al inicio del rango, el estándar simple. Stripe divide entre los suscriptores del inicio **más** los nuevos del periodo, lo que da una tasa menor cuando entraron muchos. Tenshi usa solo el inicio porque es la base que puedes comprobar a mano (es `active_at_start`, en la respuesta) y no cambia al mover el final del rango; si quieres el número de Stripe, divide `churned` entre `active_at_start + new_subscriptions + trials_converted`. *¿La conversión es de una cohorte?* No: `conversion_rate` son las pruebas que se convirtieron en el rango entre las que empezaron en él, así que un rango corto puede pasar de 1. *¿Resto un cupón?* El descuento recurrente se resta (es lo que pagará el cliente); un cupón `once` no. Stripe te deja elegir; Tenshi elige el camino conservador para los cupones recurrentes y el precio completo para `once`.

**Características de plan que leen otros módulos.** La marca de una empresa lee dos banderas cuando `TENANCY.ORG_BRANDING` está encendido: `branding` (logo, color de acento, nombre para mostrar) y `white_label` (ocultar «powered by», un slug, el nombre del remitente). Agrégalas a `features[]` de un plan como cualquier otra bandera (`"features": ["branding"]`). Con `ORG_BRANDING = basic` solo cuenta `branding`; con `white_label` un plan con `white_label` obtiene todo y un plan con solo `branding` obtiene el nivel básico. Una empresa cuyo plan pierde la característica conserva lo que guardó; solo deja de aplicarse. Un guardado que necesita una característica que falta responde `402 feature_not_in_plan` con `data.upgrade_available`, verdadero cuando algún plan del catálogo la tiene. Mira [Multi-tenant 3.6](multi-tenant.md#36-marca-y-marca-blanca). Una tercera, `custom_domain`, se lee cuando `TENANCY.CUSTOM_DOMAINS` está encendido: el plan la necesita junto a `white_label` para que una empresa use un dominio propio. Mira [Multi-tenant 3.9](multi-tenant.md#39-dominio-propio). Una cuarta, `ai_advanced`, abre la IA avanzada para un plan pago; un plan gratis solo usa los modelos de IA que no cuestan nada. Ver [IA y agentes](ai-and-agents.md).

| Archivo | Qué mirar |
|---------|-----------|
| `test/unit/BusinessMetrics.test.ts` | el precio por mes (mes, año, semana, día, cantidades), las razones, el rango de la petición, los meses de la serie, el redondeo por moneda |
| `test/integration/BusinessMetrics.test.ts` | los conteos (una compra que reemplaza a otra no es churn ni nueva; una prueba convertida no es nueva), el MRR (cupones, crédito, bajada programada, gracia, pruebas, dos monedas), las pruebas y la conversión (un periodo como prueba), el churn por motivo, un reembolso parcial, un rango vacío y la serie |
| `test/e2e/SubscriptionMetrics.e2e.test.ts` | `403` para un cliente, `400` por un rango malo, una cancelación con motivo que aparece en las métricas, un resume que lo borra, la lista en `/app/capabilities`; `BillingMulti.e2e.test.ts`: `403` para el admin de una empresa |

### 3.9 Agencias: quién paga por cada cliente

Con `TENANCY.SUB_ACCOUNTS` encendido, un espacio de una agencia puede estar cubierto por la **suscripción de la agencia**. La suscripción sigue ligada a la organización: el espacio es un inquilino propio; solo el **plan** viene de la agencia.

- **Cobro `parent`.** El plan de la agencia cubre los espacios creados mientras `TENANCY.SUB_ACCOUNT_BILLING` era `parent` (el modo se guarda en `organizations.billing_mode` al crear, así que un cambio posterior del interruptor aplica solo a los siguientes). Los **límites son por espacio**: cada uno tiene su propio límite `members` y sus propios contadores, tomados del plan de la agencia. Los créditos del plan van a la agencia.
- **El límite `client_workspaces`** (un límite de plan, métrica `client_workspaces`) acota cuántos espacios cubiertos puede tener la agencia. Es **opt-in**: un plan que no lo tenga permite **0**, así que un plan de agencia debe decir cuántos. Crear uno más responde `402 client_workspaces_limit` con `data: { limit, used, plan, upgrade_available, metric }`. Cuenta los espacios que la agencia todavía posee (no traspasados ni cerrados); mira `each` abajo para el otro modo, y `TENANCY.MAX_CLIENT_WORKSPACES` sin el módulo billing.
- **Dentro de un espacio cubierto**, `GET /me/subscription` responde `{ plan, subscription: null, seats, trial_available: false, covered_by_agency: true, agency_name }`: el plan que recibe el espacio, sus propios asientos, el nombre de la agencia que paga (como lo nombra `GET /me/credits`) y nada del pago de la agencia. Suscribirse ahí responde `409 covered_by_agency` (lo hace la agencia).
- **Cobro `each`.** Cada espacio paga lo suyo como cualquier empresa (su plan y sus pagos). **El límite `client_workspaces` aplica en los dos modos** con el módulo billing encendido: cuenta los espacios que la agencia todavía posee (no entregados ni cerrados), pague quien pague. Sin el módulo billing el tope es `TENANCY.MAX_CLIENT_WORKSPACES` (25 por defecto, `0` = sin límite).
- **Sin prueba gratis mientras la agencia es dueña.** Un espacio que la agencia creó y no ha entregado nunca recibe la prueba gratis (`trial_available: false`), en `parent` y en `each`: si no, una agencia podría abrir espacios para juntar pruebas. La agencia puede dar un cupón. Tras el traspaso el dueño nuevo tiene las reglas de prueba de cualquier empresa. *Decisión del dueño, recomendado: mantener.*
- **Una agencia cerrada deja de cubrir.** La cobertura lee el estado de la agencia: desde que la agencia se cierra, los espacios que cubría pagan lo suyo (usan el plan predeterminado hasta que su dueño se suscriba).
- **En un traspaso**, el espacio deja de estar cubierto al instante: ya no cuenta contra `client_workspaces`, usa su propio plan (el predeterminado hasta que su dueño se suscriba) y puede usar la prueba de una empresa nueva. No se borra nada ni se mueve ningún pago; la suscripción de la agencia no se toca.

### 3.10 Cuando lo que tienes no cabe en el plan

Dos límites cuentan lo que **existe ahora** (no una cuota de un periodo): `members` (los asientos: miembros activos **más** invitaciones pendientes sin vencer, con `TENANCY.SEATS` encendido) y `client_workspaces` (los espacios de cliente de una agencia que no están en pausa, entregados ni cerrados). Cuando una empresa pasa a un plan con menos espacio, Tenshi distingue **quién eligió** el cambio ([ADR 0031](../adr/0031-plan-fit-block-voluntary-downgrade-pause-on-cancel.md)):

| Cómo se achica el plan | Qué pasa |
|---|---|
| El dueño elige un plan más chico (`POST /me/subscription`, `POST /me/subscription/change`, una bajada programada para el fin del periodo) | **Se rechaza** con `409 plan_over_limit` y `data.over` (`[{ metric, limit, used, members?, invitations? }]`). El dueño ajusta antes: quita o suspende personas, cancela invitaciones, pausa, entrega o cierra espacios de cliente. |
| Una cancelación, un vencimiento, una renovación fallida que termina, la plataforma que cambia el plan, una bajada programada que se aplica | **Nunca se rechaza** (cancelar nunca se bloquea). Lo que no cabe **queda en pausa**, nunca se borra. |

**Pregunta antes de cambiar.** `GET /me/subscription/fit?plan_code=` (permiso `organization.billing`) responde `{ plan_code, fits, over }`; `GET /me/subscription/change/quote` suma el mismo `over`, así la pantalla de planes puede decir «este plan permite 2 personas y tienes 3 más 1 invitación» antes del clic. Las dos leen el mismo contador (`tenshi/billing/PlanFit.ts`); el módulo dueño de las filas registra cómo contarlas (`registerPlanFit`), así billing nunca importa organizations.

**Qué se pausa, en este orden** (`tenshi/builtin/organization/services/PlanFitEnforcement.ts`, una sola pasada central, idempotente, después de cada evento de suscripción):

1. las invitaciones pendientes, la más nueva primero (se cancelan: una invitación no es un dato);
2. los miembros, el último que entró primero, **nunca un dueño** (`status: suspended`, `suspended_reason: "plan_limit"`; sus sesiones en esa empresa terminan);
3. los espacios de cliente de una agencia, el más nuevo primero (`paused: true`, `paused_reason: "plan_limit"`): nadie entra (`409 workspace_paused`), no cuentan contra `client_workspaces` y sus datos quedan.

Una agencia con cobro `parent` también ajusta los asientos de cada espacio que paga. Cuando el plan vuelve a crecer, lo que pausó el plan vuelve **solo** (lo último pausado primero, hasta donde quepa). Lo que suspendió o pausó **una persona** (`suspended_reason: null`, `paused_reason: "manual"`) nunca vuelve solo. Quienes pagan (dueños y admins) reciben el aviso `PLAN_FIT_PAUSED` (qué quedó en pausa y cómo recuperarlo) y cada miembro suspendido `PLAN_FIT_MEMBER_PAUSED`, en su idioma, en la app y por correo.

**Elige tú qué queda.** Una agencia cambia cuál espacio queda activo con `POST /organization/clients/:id/pause` y `POST /organization/clients/:id/resume` (`organization.client_manage`; reanudar responde `402 client_workspaces_limit` si el plan está lleno). Un espacio en pausa todavía se puede entregar (eso lo reactiva) o la agencia lo puede cerrar (`DELETE /organization/delete?id=`). Un miembro suspendido vuelve con `PUT /organization_member/edit?id= { "status": "active" }` cuando hay asiento.

**¿Es el estándar?** Sí. Vercel y Atlassian piden ajustar (quitar miembros, proyectos) antes de dejarte pasar a un plan más chico. Buffer te deja elegir qué canales quedan cuando tu plan se achica y Zapier apaga lo que pasa del límite; ninguno borra nada. Bloquear una cancelación hasta que el cliente limpie es un patrón oscuro que varios países prohíben, así que cancelar siempre pasa.

**¿Cuál elijo?** No hay interruptor: la regla es fija porque las alternativas pierden. *¿Borrar lo que sobra?* Una tarjeta vencida borraría el trabajo de un cliente. *¿Solo lectura?* Cada módulo necesitaría un segundo modo y la gente de más seguiría usando los asientos. *¿Bloquear la cancelación?* No se permite en varios países y enoja al cliente. Una empresa que quiera otro orden lo cambia a mano antes del cambio (pausa o suspende a quien elija): la pasada solo toca lo que todavía sobra.

| Archivo | Qué mirar |
|------|-----------------|
| `test/unit/PlanFit.test.ts` | el ajuste (igual cabe, un límite que falta, el `client_workspaces` opt-in), el orden de lo que se pausa y de lo que vuelve, los avisos en todos los idiomas |
| `test/e2e/PlanFit.e2e.test.ts` | `409 plan_over_limit` con el mismo `over` que fit y quote; una cancelación al plan predeterminado con 3 miembros y 1 invitación; una agencia con 3 espacios que pasa a un plan con 1; el intercambio; entrar a un espacio en pausa; el traspaso de uno en pausa; el tipo; la regla por defecto; la consola |

### 3.11 Planes de cortesía y los correos de cobro

**Un plan de cortesía** es un plan que la plataforma da sin pago: un socio, alguien que reseña el producto, un cliente al que compensas. `POST /subscriptions` (permiso `subscription.create`) siempre da uno, de tres formas:

| Cuerpo | Qué recibe el dueño |
|---|---|
| `{ "user_id": "...", "plan_code": "pro", "forever": true }` | El plan se renueva solo, gratis, cada periodo, hasta que la plataforma lo termine. |
| `{ "user_id": "...", "plan_code": "pro", "current_period_end": "2027-06-30T00:00:00Z" }` | El plan hasta ese día (debe ser futuro). |
| `{ "user_id": "...", "plan_code": "pro" }` | Un periodo del plan. |

En modo multi-tenant el cuerpo nombra la empresa (`organization_id`) en lugar del usuario. Cualquiera de las tres formas puede llevar `quantity`, los asientos que da ([3.12](#312-cobro-por-asiento)). `forever` y `current_period_end` juntos, una fecha pasada o un `forever` que no es booleano responden `400` con `data.errors` nombrando el campo.

- **Nunca se cobra.** No se encola renovación, nunca pasa a `past_due` y no hay recordatorio de renovación: `next_charge` y `renewal_notice_at` son `null`. Al terminar, la plataforma publica `subscription.expired`, el dueño queda en el plan por defecto y el encaje del plan de 3.10 pausa lo que ya no cabe.
- **Nada que renovar ni cambiar.** `POST /me/subscription/renew`, `POST /me/subscription/change` y la cotización responden `409` con `data.reason: "complimentary"`. **Comprar un plan la reemplaza** (como Chargebee): la compra es una suscripción pagada nueva y la cortesía termina con `cancel_reason: "plan_replaced"`.
- **La web la ve.** Toda suscripción dice `complimentary` y `ends_at` (el último día de una cortesía con fin, `null` si se renueva sola o si es pagada); `GET /me/subscription` también dice `complimentary` arriba, también dentro de un espacio cubierto por una agencia que tiene un plan de cortesía. La pantalla muestra «Cortesía hasta {ends_at}» y esconde los botones de pago.
- **Las métricas la cuentan aparte.** Un plan de cortesía no está en `counts`, `plans`, `mrr`, `new_subscriptions`, el churn ni `active_at_start`: está en `complimentary_active`. Una compra que reemplaza una cortesía cuenta como suscripción pagada nueva.

**Los correos de cobro.** El modelo son los correos al cliente de Stripe Billing: cada momento de la vida de un plan manda **un** aviso en la app y **un** correo (el genérico `notificationEmail`, en [el idioma de cada persona](i18n.md)) a quienes pagan (`billingRecipients`: el usuario en modo single, los dueños y administradores de la empresa en modo multi), con un botón a la página de facturación. `tenshi/builtin/notification/subscribers/SubscriptionNotices.ts`:

| Evento | Aviso | Qué dice |
|---|---|---|
| `subscription.activated` (una compra), `subscription.renewed` con `fromTrial` (una prueba que pasó a pagada) | `SUBSCRIPTION_ACTIVATED` | «Tu plan {plan} está activo» y el próximo pago (monto y fecha) cuando lo hay. Un plan de cortesía: «Tienes el plan {plan}», hasta cuándo, y ni una palabra de pagos. |
| `subscription.changed` | `SUBSCRIPTION_CHANGED` | Una mejora aplicada: el plan nuevo desde hoy. Una baja programada: «Tu plan cambia a {plan} el {fecha}» y cómo deshacerlo. Si solo cambian los asientos: de cuántos a cuántos, y desde cuándo. |
| `subscription.canceled` al final del periodo | `SUBSCRIPTION_CANCELED` | «Cancelaste {plan}; sigue activo hasta el {fecha}», el plan al que pasa la cuenta y cómo reactivarlo. |
| `subscription.resumed` | `SUBSCRIPTION_RESUMED` | «Tu plan sigue activo», deshaga la cancelación quien la deshaga. Con `paidByHand` (nadie cobra solo el próximo periodo, y hay algo que pagar) también dice que hay que pagarlo antes de su fecha o guardar una tarjeta. |
| `subscription.expired` | `SUBSCRIPTION_ENDED` | «Tu plan {plan} terminó; ahora estás en {plan por defecto}». No se borró nada. |
| `payment.refunded` | `PAYMENT_REFUNDED` | Cuánto se devolvió, todo o una parte, y de qué pago (su número de recibo; si no, su referencia). |

**Nunca dos correos por lo mismo.** El recibo ya dice lo que se pagó, así que ningún aviso repite un monto pagado. Una prueba gratis que empieza no manda nada (el recordatorio antes de que termine ya existe). Una cancelación que aplica ya solo manda «terminó». Un plan que termina porque otro lo reemplazó, y la cancelación y el fin que hace el cierre de una empresa, no mandan nada. Una baja programada se avisa cuando se programa, no otra vez cuando se aplica (el evento lleva `fromSchedule: true`). Los recordatorios antes de una fecha, el pago fallido y los puestos en pausa siguen con sus propios avisos (la tabla que sigue, `PlanFitNotices.ts`).

**Antes de una fecha, y cuando un cobro falla** (`BillingNotices.ts`). `NOTIFICATIONS.BILLING_UPDATES_ENABLED` no los toca: cada uno tiene su propio ajuste, y `0` días lo apaga.

| Evento | Aviso | Qué dice | Ajuste |
|---|---|---|---|
| `subscription.trial_ending` | `SUBSCRIPTION_TRIAL_ENDING` | Cuándo termina la prueba, y qué se cobra y a qué tarjeta cuando hay una | `PLANS.TRIAL_NOTICE_DAYS` (3) |
| `subscription.renewal_due` | `SUBSCRIPTION_RENEWAL_DUE` | El cliente paga a mano: paga el próximo período, con el botón, y una vez más el último día | `PLANS.RENEWAL_NOTICE_DAYS` (7) |
| `subscription.renewing_soon` | `SUBSCRIPTION_RENEWS_SOON` | Un período de **6 meses o más** que se cobra solo: el día, el monto, la tarjeta y cómo cancelar antes. Una vez por período; ninguno cuando no hay nada que cobrar | `PLANS.AUTO_RENEWAL_NOTICE_DAYS` (15) |
| `subscription.expiring` | `SUBSCRIPTION_ENDS_SOON` | Un plan **pagado por adelantado** (`prepaid`) termina y no se renueva: págalo otra vez, con el botón a los planes. Una vez | `PLANS.EXPIRY_NOTICE_DAYS` (7) |
| `subscription.renewal_failed` | `SUBSCRIPTION_PAYMENT_FAILED` | El cobro falló (en cada intento), o terminó sin pago un período que se paga a mano: hasta cuándo funciona el plan y qué hacer | `PLANS.RETRY_DAYS`, `PLANS.GRACE_DAYS` |
| `payment_method.backup_charged` | `PAYMENT_METHOD_BACKUP_CHARGED` | La tarjeta principal falló y pagó la de respaldo | ninguno |

*Ejemplo.* Una panadería paga Pro por año con una tarjeta guardada, y el año termina el 30 de junio. El 15 de junio su dueño lee «Tu plan Pro se renueva el 30 de junio», cuánto se cobrará y a qué tarjeta. Si ya no lo usa, lo cancela a tiempo. Sin ese aviso, lo primero que ve es un cobro que había olvidado, y le pide al banco que le devuelva el dinero: una disputa te cuesta el dinero y una comisión.

**¿Cuál elijo? (el aviso de un plan largo)** Deja los 15 días. Las redes de tarjetas piden un recordatorio antes de una renovación larga: Mastercard lo pide entre 7 y 30 días antes, para planes de 6 meses o más. Las fuentes no coinciden en la ventana exacta, así que revisa la regla vigente de tu proveedor. Pon `0` solo cuando tu proveedor ya manda ese recordatorio. Un plan mensual no recibe ninguno a propósito: doce recordatorios al año le enseñan a la gente a ignorarlos, y su recibo ya dice lo que se pagó.

La lista completa, con los avisos que no son de un plan: [qué avisos manda tu SaaS](notifications-and-email.md#qué-avisos-manda-tu-saas).

**¿Cuál elijo?** Deja `NOTIFICATIONS.BILLING_UPDATES_ENABLED` en `true` (por defecto) cuando el proveedor de pagos no manda correos propios sobre el plan (Tilopay, una transferencia manual, el proveedor falso). Ponla en `false` cuando el proveedor de pagos ya manda estos correos a tus clientes (Stripe Billing puede, desde su panel), para que nadie reciba dos. Es live: sin reiniciar. `npm run tenshi email preview` muestra cada aviso de cobro en los cinco idiomas, claro y oscuro.

**Con tus palabras.** Cada uno de estos textos puede ser tuyo, idioma por idioma: «¡Te damos la bienvenida! {plan} ya es tuyo» en vez de «Tu plan {plan} está activo». Cómo, con las variables de cada uno: [avisos del sistema](notifications-and-email.md#los-avisos-del-sistema-con-tu-propio-texto).

| Archivo | Qué mirar |
|------|-----------------|
| `test/integration/SubscriptionComplimentary.test.ts` | las tres formas, nunca se cobra, el fin al plan por defecto, el caso de la agencia |
| `test/e2e/SubscriptionComplimentary.e2e.test.ts` | el `400` del cuerpo, `complimentary` y `ends_at` en cada respuesta, el `409` al renovar o cambiar, comprar reemplaza la cortesía, `complimentary_active` |
| `test/unit/SubscriptionNotices.test.ts` | los textos en todos los idiomas, un plan de cortesía sin una palabra de pagos, la vista previa tiene cada aviso |
| `test/e2e/SubscriptionNotices.e2e.test.ts` | cada evento manda un aviso y un correo, una vez: una compra, una prueba que pasa a pagada, una mejora y una baja programada, una cancelación y su reactivación, un fin, una cortesía y la compra encima, un reembolso, y nada con la llave apagada |

### 3.12 Cobro por asiento

**Un asiento es el lugar de una persona que puede entrar a la empresa. Si compras 5 asientos, entran 5 personas.** Un precio puede ser **por asiento** (`plan_prices.per_seat`): su `amount` es lo que cuesta una persona en cada periodo, la empresa dice cuántos asientos quiere (`quantity`) y paga `monto × cantidad`. Es el modelo de GitHub y de Google Workspace. Solo existe en modo `multi` con `TENANCY.SEATS` encendido (tiene que haber personas que contar), y nunca en un precio `lifetime`.

*Un ejemplo con números.* El plan **Team** cuesta **7.00 USD por persona y mes**.

| Qué pasa | Qué se cobra |
|---|---|
| La empresa tiene 3 personas y compra **5 asientos** | `7.00 × 5 = 35.00`. Caben cinco personas: puede invitar a dos más |
| Invita a la 6.ª persona | Nada: `402 seats_limit` con `per_seat: true` («compra más asientos») |
| Pasaron 10 de los 30 días y sube a **8 asientos** | Solo los 3 asientos nuevos, por los 20 días que quedan: `7.00 × 3 × 20 / 30` = **14.00**. La fecha de cobro no se mueve |
| Baja a **6 asientos** | Nada ahora. Los 8 asientos siguen hasta el fin del periodo y después tiene 6 |
| La renovación, en la fecha de siempre | `7.00 × 6 = 42.00` |
| Tiene un cupón de 10 % | El cupón se resta una sola vez del total: `42.00 − 4.20 = 37.80` |

**Crear el precio.** El plan y sus límites son los de siempre; solo el precio dice `per_seat`. Los planes de ejemplo no cambian: este es un plan tuyo.

```bash
curl -X POST http://localhost:3000/plan_price/add ... \
  -d '{ "plan_id": 140, "amount": 700, "per_seat": true, "currency": "USD", "interval": "month" }'
```

**Comprar.** `POST /me/subscription` con `quantity`. Sin ella, la empresa compra los asientos que usa ahora (sus miembros activos más sus invitaciones pendientes, mínimo 1). Menos de los que están en uso responde `409 plan_over_limit`.

```bash
curl -X POST http://localhost:3000/me/subscription ... -H "Idempotency-Key: {{unique_key}}" \
  -d '{ "plan_code": "team", "price_id": 21, "quantity": 5, "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

**Cambiar los asientos.** `POST /me/subscription/seats { "quantity": 8 }`, con `Idempotency-Key`. `quantity` es el **total** que tendrá la empresa, no cuántos suma. `GET /me/subscription/seats/quote?quantity=8` responde los mismos números antes de cobrar nada, con el mismo código:

```json
{
  "kind": "upgrade", "applies": "now", "in_trial": false, "from_price_id": 21, "to_price_id": 21, "to_plan_code": "team",
  "from_quantity": 5, "to_quantity": 8, "currency": "USD", "current_amount": 3500, "new_amount": 5600,
  "credit": 0, "charge_now": 1400, "charge_now_display": "14.00", "credit_display": "0.00", "leftover_credit": 0, "over": [],
  "effective_at": "2027-01-11T00:00:00.000Z", "added_seats_until": "2027-01-31T00:00:00.000Z",
  "new_period_start": "2027-01-01T00:00:00.000Z", "new_period_end": "2027-01-31T00:00:00.000Z"
}
```

`added_seats_until` es el día hasta el que `charge_now` paga los asientos agregados. En cualquier otro cambio es `null`, y así la pantalla sabe qué escribir: «3 asientos más hasta el 31 de enero: 14.00 hoy. Desde el 31 de enero: 56.00 al mes».

| Cambio | Cuándo | Qué se cobra |
|---|---|---|
| Más asientos | Ahora, cuando el pago tiene éxito | Solo los asientos agregados, por el tiempo que queda del periodo. La fecha de cobro se queda igual |
| Menos asientos | Al fin del periodo (`PLANS.DOWNGRADE_AT_PERIOD_END`), y solo si la gente cabe (`409 plan_over_limit` con `data.over`) | Nada ahora; la renovación cobra el total nuevo. `POST /me/subscription/change/cancel` lo deshace |
| Cualquiera, en una prueba gratis | Ahora | Nada |

**Más asientos, en simple.** Pagas 3 asientos de $7 el día 1 de cada mes. El 16, con medio mes por delante, necesitas 2 más. Pagas esos 2 asientos por medio mes: **$7.00 hoy**. El día 1, el de siempre, pagas los 5: **$35.00**. No se mueve nada más. Slack, GitHub, Linear y Notion hacen lo mismo. Los detalles:

- **Al centavo.** El cobro es lo que queda del total nuevo menos lo que queda del actual, cada uno redondeado hacia abajo: `floor(35.00 × 15/30) − floor(21.00 × 15/30) = 17.50 − 10.50 = 7.00`. Dos aumentos el mismo día cuestan lo mismo que uno solo.
- **El periodo siguiente ya está pagado** (la empresa renovó antes de tiempo): paga los asientos agregados por lo que queda de este periodo y por todo el que ya pagó. Las fechas se quedan igual.
- **Un cobro muy pequeño es gratis.** Un asiento más el último día son 23 centavos, y ningún proveedor de tarjetas lo acepta (Stripe pide al menos 0.50 USD). Por debajo de `PLANS.MIN_PRORATED_CHARGE` no se cobra nada y los asientos se agregan al momento: la compra nunca falla por unos centavos. El monto se recuerda y la siguiente subida del mismo periodo lo paga también ([3.15](#315-el-dinero-cuadra-siempre)), así que muchas subidas chicas no son una forma de tener asientos gratis. El monto va por moneda ([CONFIGURATION](../CONFIGURATION.md)); la misma regla cubre el cobro proporcional de cualquier cambio de plan.
- **Un pago que llega tarde** (una transferencia aprobada después de esa fecha) no agrega los asientos, porque los días que pagaba ya pasaron: el dinero queda como crédito para el próximo cobro.
- **Sí empieza un periodo nuevo** cuando el cambio es a otro plan, intervalo o precio. El crédito de ese cambio es de todos los asientos que la empresa tiene en ese momento, también los agregados.

Es un cambio de plan al mismo precio con otra cantidad, así que tiene las mismas reglas: un cambio por llave y el aviso por correo («Los asientos de tu plan Team pasaron de 5 a 8»). `POST /me/subscription/change` también recibe `quantity`, para pasar de otro plan a uno por asiento. Un espacio que paga su agencia responde `409 covered_by_agency`, y un plan de cortesía `409 complimentary`.

**Un solo número decide quién cabe.** En un plan por asiento el límite `members` **es** la cantidad de asientos, y el límite escrito en el plan no cuenta. `GET /me/subscription` y `GET /me/usage` lo dicen en `seats` (`null` en modo single o con `TENANCY.SEATS` apagado):

```json
{ "per_seat": true, "quantity": 5, "limit": 5, "used": 3, "available": 2 }
```

`per_seat: true` es la señal para la pantalla: muestra «Comprar más asientos» en vez de «Cambiar de plan». `limit` y `used` están en todos los planes, por asiento o no.

**Una sola función calcula el dinero.** `periodTotal` (`tenshi/billing/SeatPricing.ts`) es el único lugar que multiplica. La compra, las renovaciones, el prorrateo, las cotizaciones, `next_charge`, el cupón, el recibo, el MRR y los proveedores de pago se lo preguntan, así que dos de ellos no pueden diferir ni en un centavo. El recibo lo dice con palabras (`Team (mensual): 5 asientos × USD 7.00`, y los agregados `Team: 2 asientos agregados × USD 7.00, hasta el 31 de enero de 2027 (proporcional)`) y `GET /subscriptions/metrics` suma `paid_seats`. Cómo lo cobra cada proveedor: [pagos 3.5](payments.md#35-precios-por-asiento-en-cada-proveedor).

**Una cortesía con asientos.** `POST /subscriptions` también recibe `quantity`: un plan de cortesía con 10 asientos deja entrar a 10 personas, en cualquier plan. Sin ella vale el límite del plan. Solo la plataforma la cambia (`PUT /subscriptions/:id { "quantity": 15 }`); en una suscripción pagada eso responde `409 paid_subscription`, porque los asientos los compra el dueño.

**De la página de precios a la pantalla de pago.** El visitante elige 5 asientos antes de tener cuenta. `PUT /me/plan_intent { "plan_code": "team", "price_id": 21, "quantity": 5 }`, o `plan_intent` en `POST /auth/register`, guarda los 5, y `GET /me/context` se los devuelve a la pantalla de pago. `quantity` es opcional y se valida igual que la compra.

**¿Cuál elijo? Niveles o asientos.**

| Si... | Elige |
|---|---|
| Tus clientes son pocos, pequeños y parecidos, y quieres un precio que se entienda de un vistazo («Pro: hasta 10 personas, 19.00») | **Niveles**: Free, Pro, Business, cada uno con su límite `members` |
| Cada cliente tiene un equipo que crece mes a mes y cada persona le saca provecho al producto (un CRM, una mesa de ayuda, una herramienta de proyectos) | **Por asiento** |
| Lo que te cuesta dinero no son las personas (archivos, IA, mensajes) | **Niveles** con cuotas o créditos; un asiento cobraría lo que no es |
| Una agencia paga los espacios de sus clientes | **Niveles** con `client_workspaces`: cada espacio recibe los asientos de la agencia, y eso es difícil de explicar por persona |
| Todavía no sabes | **Niveles**: más fáciles de explicar y de cambiar. Agrega un plan por asiento cuando los clientes pidan «una persona más» |

Los dos son estándar de la industria: GitHub, Slack, Notion y Google Workspace cobran por asiento, y muchos SaaS pequeños venden niveles. Se pueden mezclar: Free con 2 miembros, y Team por asiento. El costo de los asientos: la gente comparte una cuenta para ahorrarse uno, y la factura cambia cuando cambia el equipo. El costo de los niveles: el cliente con 11 personas paga un nivel entero por una sola.

**Si apagas `TENANCY.SEATS` después**, los precios por asiento dejan de mostrarse y de venderse, las suscripciones que tienen uno siguen pagando los asientos que compraron, y `npm run doctor` lo dice (revisión `seat-prices`).

| Archivo | Qué mirar |
|------|-----------------|
| `test/unit/SeatPricing.test.ts` | el total, el cupón sobre el total, cuándo un precio puede ser por asiento, la línea del recibo en los cinco idiomas |
| `test/unit/ChangeDecision.test.ts` | el ejemplo de los asientos agregados (7.00 hoy, misma fecha), subir dos veces, el último minuto de un periodo, los meses de 28 y 31 días, una moneda sin decimales y el periodo siguiente ya pagado |
| `test/e2e/SeatBilling.e2e.test.ts` | toda la vida: comprar 3, la 4.ª persona recibe `402`, subir a 5, bajar (`409`, programado, deshecho), las renovaciones, los recibos, el cupón, las métricas, una prueba, una cortesía, una agencia |

### 3.13 Los planes en el idioma de cada cliente, y la vuelta a su dominio

**Los planes.** Escribes el plan una vez. Si vendes en más idiomas, agrega los otros en el mismo plan:

```bash
curl -X POST http://localhost:3000/plan/add ... \
  -d '{ "code": "team", "name": "Team", "description": "For teams that grow.",
        "translations": { "es": { "name": "Equipo", "description": "Para equipos que crecen." } } }'
```

Un cliente que lee en español ve **Equipo** en la lista de precios, en su suscripción, en la página donde paga, en los correos y en el recibo. Los demás ven **Team**. El cliente nunca recibe `translations`, solo el texto ya elegido; la consola recibe los dos, para editarlos. Los tres planes de ejemplo vienen en los cinco idiomas. Las reglas de una edición, y cuándo vale la pena traducir: [Idiomas](i18n.md#tus-planes-paquetes-y-acciones-en-varios-idiomas).

**La vuelta.** Un cliente que trabaja en su propio dominio (`app.agency.com`) paga en la página de Stripe. Sin ayuda volvería a tu dominio principal, donde no tiene sesión. El front end dice dónde está con `return_host`:

```json
{ "plan_code": "team", "provider": "stripe", "flow": "redirect", "return_host": "app.agency.com" }
```

Es opcional al comprar, renovar, cambiar el plan, los asientos y los paquetes de créditos. Solo cuenta si ese host abre la empresa activa en ese momento; si no, el cliente paga igual y vuelve al dominio principal. Los detalles: [multi-tenant 3.9](multi-tenant.md#39-dominio-propio).

| Archivo | Qué mirar |
|------|-----------------|
| `test/e2e/Translations.e2e.test.ts` | los planes, paquetes y acciones en cada idioma, la consola con el original, el recibo que conserva su texto |
| `test/e2e/ReturnHost.e2e.test.ts` | cada pago vuelve al dominio de la empresa; al de otra empresa, a uno inventado o a uno que dejó de funcionar, nunca |

### 3.14 Los planes en un archivo: `plans apply` y `plans export`

Todo lo que vendes cabe en un archivo sin secretos: los planes con sus precios, límites y funciones, los cupones, los paquetes de créditos y el precio en créditos de cada acción. Lo escribes tú (o la skill `tenshi-billing-setup`, [Skills](../SKILLS.md)), miras qué cambiaría y lo aplicas:

```bash
npm run tenshi plans -- export --file=plans.json             # de la base de datos a un archivo
npm run tenshi plans -- apply --file=plans.json --dry-run    # qué cambiaría; no se escribe nada
npm run tenshi plans -- apply --file=plans.json              # todo o nada, en una transacción
```

```json
{
  "plans": [
    { "code": "free", "name": "Free", "is_default": true, "limits": { "exports_per_month": 5 } },
    { "code": "pro", "name": "Pro", "translations": { "es": { "name": "Profesional" } }, "limits": { "exports_per_month": 100 },
      "prices": [{ "amount": 700, "currency": "USD", "interval": "month", "trial_days": 14 }] }
  ]
}
```

Un archivo completo para copiar: `automation/specs/plans.example.json`. Las claves son las de `POST /plan/add`, `/plan_price/add`, `/coupon/add` y la administración de los créditos, y las reglas también, porque es el mismo código: la auditoría tiene cada cambio, hecho por el sistema, y los servidores encendidos leen los planes nuevos sin reiniciar.

| El archivo dice | Qué pasa |
|---|---|
| Lo mismo que la base de datos | Nada. Córrelo dos veces y la segunda dice `Nothing to change` |
| Otro monto en un precio que nadie usó | El precio cambia |
| Otro monto en un precio que alguien paga | El viejo se **archiva**, y quien lo paga lo conserva; se crea uno nuevo |
| `prices` sin uno que existe | Ese precio se archiva. `prices`, `limits` y `features` son la lista completa |
| Un plan sin `limits` (o sin cualquier otro campo) | Ese campo se queda como está |
| Nada sobre un plan de la base de datos | Se queda como está, y el comando lo dice |
| `"status": "archived"` | El plan ya no se vende, el comando dice cuántas suscripciones lo conservan, y no se puede deshacer |
| `"translations": { "es": null }` | Se quita el español; los otros idiomas se quedan. Un idioma apagado no se escribe ahora, el comando lo dice, y lo que tiene la base de datos se conserva |
| Otras condiciones en un cupón (`percent_off`, `duration`...) | Rechazado: la gente ya lo tiene. Archívalo y crea otro código |
| Ningún plan con `is_default` | Rechazado: sin un plan por defecto, quien no paga no tiene **ningún límite** |
| Un error de tecleo, un secreto, un plan repetido | Rechazado, con todos los errores en una lista, y no se escribe nada |

**Un producto sin plan gratis** también tiene un plan por defecto: `"is_default": true`, `"is_public": false` y sus límites en `0`.

**¿Cuál elijo, el archivo o la pantalla de la plataforma?** El archivo para empezar, y para llevar los mismos planes de `dev` a `prod`: se puede revisar y está en tu repositorio. La pantalla para un cambio de un martes. Si usas los dos, corre `export` antes de editar el archivo, para que no deshaga lo que se cambió en la pantalla. **¿Es estándar?** Sí: es «configuración como código», lo que hace Terraform con los servidores y la CLI de Stripe con sus fixtures.

| Archivo | Qué mirar |
|------|-----------------|
| `test/e2e/PlanFile.e2e.test.ts` | crear todo, la segunda corrida sin cambios, el precio que alguien paga, el plan archivado, las traducciones, todo o nada |
| `test/unit/PlanFile.test.ts` | las opciones del comando y los secretos que rechaza |

### 3.15 El dinero cuadra siempre

Una regla está por encima de todas las demás de este módulo: **el dinero que entró nunca se pierde, y nadie paga por algo que no tiene.** Todo lo que sigue es esa regla en un caso. El porqué: [ADR 0033](../adr/0033-money-that-came-in-is-never-lost.md).

**Lo que se pagó de verdad.** Cada periodo guarda una fila en `period_payments` con dos montos: lo que **vale** al precio de lista y lo que se **pagó** por él (el cobro más el saldo del dueño que usó, que ya se había pagado antes). Los asientos agregados a mitad tienen su propia fila. Lo que se devolvió de un pago se resta al leer la fila. Un cambio de plan devuelve la parte sin usar **de lo que se pagó**, nunca del precio de lista. Nunca es más que el precio de lista, nunca más que lo pagado, y es 0 si no se pagó nada.

Pasar de un plan de US$30.00 a uno de US$90.00 el día 10 de 30 (quedan 20 días):

| Lo que se pagó por el periodo | Lo que queda de eso | Cobro del cambio |
|---|---|---|
| 30.00, el precio de lista | `30.00 × 20/30 = 20.00` | `90.00 − 20.00 = 70.00` |
| 15.00, con un cupón de 50 % | `15.00 × 20/30 = 10.00` | 80.00 |
| 30.00, y se devolvieron 12.00 | `18.00 × 20/30 = 12.00` | 78.00 |
| 20.00, y 10.00 de saldo del dueño | 20.00 (el saldo también era dinero) | 70.00 |
| nada: un cupón de 100 %, todo devuelto, un periodo que regaló la plataforma | 0.00 | 90.00 |

La cotización y el cambio corren la misma función, así que la pantalla muestra lo que se cobra.

**El saldo a favor es del dueño, no de una suscripción.** Lo que sobra, y lo que pagó algo que ya no se pudo entregar, es **saldo a favor del dueño**. `GET /me/subscription` lo muestra por moneda, también sin suscripción:

```json
"owner_credit": [{ "currency": "USD", "amount": 2500, "amount_display": "25.00" }]
```

- **Todo cobro lo usa**: una renovación, una compra y el pago antes de tiempo. Con 25.00 de saldo, comprar un plan de 90.00 cobra **65.00**. Con 120.00 no se cobra nada (`payment: null`) y quedan 30.00.
- **Nunca deja menos de lo que acepta un proveedor.** Un plan de 10.00 con 9.80 de saldo dejaría 0.20, que ningún proveedor de tarjetas acepta: se usan 9.50, se cobran **0.50** y quedan 0.30 (`PLANS.MIN_PRORATED_CHARGE`).
- **Paga una sola vez.** Dos transferencias de 2.00 abiertas con el mismo saldo de 5.00 (el plan cuesta 7.00): la primera que se aprueba renueva el plan; la segunda, sin ese saldo, no paga otro mes, así que sus 2.00 vuelven a ser saldo.
- **Va con el dueño**: otro plan, un plan que terminó y se compra otra vez meses después, un plan de regalo.
- **Dos monedas nunca se suman.** El saldo en otra moneda (de antes de que el proyecto cambiara `PAYMENTS.CURRENCY`, ver [3.17](#317-una-sola-moneda-para-todo-el-proyecto)) sigue siendo del dueño y vuelve cuando compra en esa moneda.
- Lo que queda de un plan que otra **compra** reemplaza pasa a saldo para el siguiente cobro. Para usarlo en el mismo cobro, cambia el plan (`POST /me/subscription/change`).
- Con saldo (igual que con un cupón) **renueva Tenshi, no el proveedor**: la suscripción de Stripe o PayPal siempre cobra su precio completo.

**El total de una compra, antes de comprar.** Con saldo a favor, el precio del plan ya no es lo que se cobra, así que la pantalla de pago le pregunta a `GET /me/subscription/quote`. Corre el **mismo código** que `POST /me/subscription` (`purchaseChargeOf`), así que el número de la pantalla es el del pago, y no escribe nada: no canjea el cupón ni empieza la prueba. Team cuesta 7.00 por asiento; una empresa con 10.00 de saldo compra 5 asientos con un cupón de 10 %:

```json
{ "plan_code": "team", "price_id": 14, "currency": "USD", "unit_amount": 700, "quantity": 5, "subtotal": 3500, "discount": 350, "coupon_code": "WELCOME10",
  "credit": 1000, "total": 2150, "total_display": "21.50", "renews_current": false, "period_start": "2026-12-01T10:00:00.000Z", "period_end": "2027-01-01T10:00:00.000Z", "trial": null }
```

- `total: 0` con `trial: null`: el saldo (o el cupón) lo cubre, y la compra empieza sin pago.
- `total: 0` con `trial: { days: 14, first_charge_at, first_charge: 4500 }`: hoy nada; 45.00 cuando termina la prueba. `period_start` es ese día.
- `renews_current: true`: el dueño ya tiene este plan, así que paga un mes más después del que está en curso.
- Los errores son los de la compra, con los mismos textos: unos asientos que no alcanzan responden `409 plan_over_limit`.

*¿Cuál elijo?* Para comprar un plan: `/me/subscription/quote`. Para pasar de un plan a otro con una suscripción en curso: `/me/subscription/change/quote` (devuelve lo que no se usó). Para explicar por qué un cupón no sirve: `/me/coupons/quote`.

**El mismo plan en otra moneda empieza de nuevo.** Quien tiene Team en dólares y compra Team en euros recibe una suscripción nueva en euros, y lo que quedaba del mes en dólares es saldo en dólares. Antes las dos eran una sola suscripción y los dólares se habrían devuelto como euros.

**Un cobro muy pequeño se recuerda.** Con asientos de US$7 y 2 días por delante de 30, un asiento más cuesta 46 centavos: ningún proveedor lo acepta, así que se agrega y no se cobra nada. El siguiente asiento del mismo periodo cuesta sus 47 centavos **más esos 46**: 0.93. Veinte subidas de un asiento pagan lo mismo que una subida de veinte; como mucho se regala un mínimo en cada periodo.

**Cuando una suscripción termina o se reemplaza, el proveedor deja de cobrarla. Siempre.** Es un solo lugar (`ProviderEndings`): el fin se escribe en `provider_subscription_endings` en la misma transacción que termina la suscripción en Tenshi, al proveedor se le pide después del commit, y el job se lo vuelve a pedir hasta que confirme («no existe» cuenta). Cubre un plan de regalo encima de uno de pago, otro plan, el mismo plan con otro proveedor, la cancelación de la plataforma, el fin de los días de gracia y la empresa que cierra. Un cobro que ya venía en camino se guarda: pago, recibo y saldo del dueño.

**Cuando renueva el proveedor, manda el proveedor.** Una suscripción que Stripe o PayPal renueva por su cuenta:

| Cuándo | Qué pasa |
|--------|----------|
| Termina el periodo | Sigue `active`: el proveedor cobra un poco después (Stripe cierra su factura cerca de una hora más tarde) |
| El proveedor dice que cobró | Empieza el periodo siguiente, con **las fechas del proveedor**: un mes que empezó el 31 de enero termina el 28 de febrero y luego el 31 de marzo, no el 28 de marzo |
| El proveedor dice que el cobro falló | `past_due`, y el aviso «no pudimos cobrar tu plan» |
| 3 horas sin noticias | Tenshi le pregunta al proveedor (un webhook que nunca llegó) y aplica lo que contesta |
| `PLANS.GRACE_DAYS` sin respuesta | `past_due`, y el aviso pide pagar: nunca dice que un cobro falló, porque no falló ninguno |

**«Tu próximo cobro es de US$35.00 el 10 de enero», también cuando renueva el proveedor.** `subscription.next_charge` trae el precio × los asientos (o los de la bajada que espera), con `charged_by: "provider"`; la fecha es `current_period_end`. Nunca trae descuento ni saldo, porque el proveedor no conoce ninguno de los dos: cuando uno aplica, Tenshi termina la suscripción allá y cobra el monto menor. En **un solo caso** sigue siendo `null`: una suscripción sin precio propio (`price_id` vacío, hecha antes de que existieran los precios) que renueva un proveedor. El monto solo lo sabe el proveedor, y el precio que el plan vende hoy puede ser otro: un número que puede estar mal es peor que ninguno.

| `charged_by` | Quién cobra | Qué mostrar |
|---|---|---|
| `provider` | Stripe o PayPal, por su cuenta | «Tu próximo cobro es de ... el ...» |
| `saved_method` | Tenshi, con la tarjeta guardada | Lo mismo |
| `customer` | Nadie: paga el dueño | «Paga ...» (`POST /me/subscription/renew`) |
| `none` | Nadie, porque `total` es 0: lo cubre el saldo o el cupón | «Tu plan se renueva solo el ...: nada que pagar» |

**Nada que pagar: se renueva solo.** Un plan de 200.00 al mes que se paga a mano, con 250.00 de saldo. Cuando termina el periodo, el job `tenshi:subscriptions` lo renueva con un cobro de 0 (su fila en `subscription_free_charges`, sin pago) y quedan 50.00 de saldo. El siguiente cuesta 150.00: se paga como siempre. Pedir un pago de 0.00, y terminarle el plan a un cliente que tiene 250.00 con nosotros, no tendría sentido.

| El saldo o el cupón... | Qué pasa al final del periodo |
|---|---|
| lo cubre todo | Se renueva solo, y a la tarjeta guardada no se le cobra. También al final de una prueba gratis |
| cubre una parte | Como siempre: el resto se paga a mano o con la tarjeta guardada |
| lo cubre después, cuando el plan ya está `past_due` | Se renueva en la siguiente corrida del job |
| lo cubre, y el dueño canceló | Termina en su día, y el saldo sigue siendo del dueño |
| no importa: lo renueva el proveedor, o es un plan prepago | No cambia nada |

**El mismo día en todas partes.** Un periodo que termina el 24 de diciembre a las 9 de la noche en Costa Rica ya es 25 en UTC. Los correos y los recibos escriben sus fechas en `PLANS.TIMEZONE`; una web que las escribe con la zona horaria de su servidor, o la del navegador, muestra otro día. `GET /app/capabilities` dice la zona en `billing.timezone` (pública: sin iniciar sesión), y todas las fechas de cobro se escriben con ella:

```ts
new Intl.DateTimeFormat("es", { dateStyle: "long", timeZone: capabilities.billing.timezone }).format(new Date(subscription.current_period_end)); // 24 de diciembre de 2026
```

Un aviso de fallo que llega **después** de que ese periodo se pagó no cambia nada. El periodo y su pago se guardan juntos, y la misma factura extiende una sola vez, aunque se avise dos veces en el mismo instante.

**Gana la última compra que se pidió.** Dos compras pueden estar esperando su dinero a la vez (dos transferencias). Cuenta el día en que se **pidió** cada una, nunca el día en que se aprobó:

| Pedida el lunes | Pedida el martes | Se aprueban | Qué tiene la empresa | Saldo |
|---|---|---|---|---|
| Big, un mes (90.00) | Big, de por vida | en cualquier orden | Big de por vida | lo que no se usó del mes |
| Big, un mes (90.00) | Team, 3 asientos (21.00) | en cualquier orden | Team con 3 asientos | lo que no se usó del mes |

Una prueba gratis no es una compra, y una compra que cubrió un cupón (sin pago) sí lo es.

**Otro precio del plan, comprado durante su prueba gratis.** En la prueba de Team por mes, la empresa compra Team por año con una transferencia. Aprobada **durante** la prueba, el año empieza cuando termina la prueba y no se pierde ningún día gratis. Aprobada **después** de que terminó, el año empieza de una vez. Si en medio se pagó el primer mes, también queda el año, y lo que no se usó del mes es saldo. Se guarda como una compra (`purpose: "subscription"`): solo es una `renewal` el pago del precio que la suscripción ya tiene. Uno que ya estaba esperando cuando actualizaste se lee igual.

**Lo que se pagó tarde.** Un pago puede llegar cuando lo que compraba ya no es posible. Siempre se guarda, con su recibo, y compra lo que puede:

- **Un cambio pedido el día 10 y pagado el día 35, después de que la renovación también se pagó:** el plan nuevo empieza cuando se paga, y lo que queda de la renovación vuelve al dueño como saldo.
- **Otro plan tomó su lugar, la empresa cerró, o los asientos eran para días que ya pasaron:** todo el pago es saldo del dueño, y un error en el log le dice a la plataforma qué pago fue, por qué y cuánto.
- **Una renovación de Team con 2 asientos, aprobada después de que la empresa subió a Big:** nadie baja de plan. Los 14.00 son saldo y la empresa sigue en Big. Lo mismo si solo subieron los asientos, y con una compra del mismo plan a un precio que ya no es el de la suscripción: un pago renueva solo lo que la suscripción tiene ahora, o la bajada que espera el próximo periodo.
- **Dos cambios pedidos desde el mismo punto, y los dos pagados:** uno de 2 a 10 asientos y otro de 2 a 4. El primero que se aprueba se aplica. El otro partía de 2 asientos y ahora hay 10, así que su dinero es saldo. Un cambio se aplica solo si la suscripción sigue siendo la misma para la que se pidió; dos veces «de 2 a 10» cobra la subida una sola vez.
- **Aprobado mientras la empresa está suspendida:** el reloj está detenido. Suspendida con 12 días por delante y reactivada dos semanas después, el periodo tiene esos 12 días y luego el mes que se pagó. No se pierde nada y no se regala ningún día suspendido.

**Otra forma de pagar el mismo plan.** Un cliente con 20 días por delante de un mes de 30.00 compra el mismo plan por año. Es otro precio, así que empieza ya, y los 20.00 no usados son saldo para el próximo cobro, igual que con cualquier otro plan (`renews_current: false` en la cotización). Comprar otra vez el **mismo** precio agrega un periodo más después del actual (`renews_current: true`). Un plan **de por vida** no tiene nada más que comprar: la compra de ese plan y su cotización responden `409` con `data.reason: "lifetime_plan"`, sea cual sea el precio.

**Cancelar al final, y deshacerlo, le llega al proveedor lo haga quien lo haga.** El dueño, la plataforma (`PUT /subscriptions/:id`) y el cierre de una empresa usan el mismo camino:

| Qué se hace | En el proveedor | En Tenshi |
|---|---|---|
| Cancelar al final del periodo | Se le dice que pare al final (Stripe), o se termina ya (PayPal, que no tiene «al final») | Sigue hasta el final de lo que se pagó |
| Deshacerlo, y el proveedor sigue | Vuelve a renovar | No cambia nada más |
| Deshacerlo, y el proveedor dice que no puede (ya la terminó) | Se deja | **Renueva Tenshi.** El aviso «tu plan sigue activo» dice que el próximo periodo no se cobra solo: hay que pagarlo o guardar una tarjeta |
| Deshacerlo, y el proveedor no contesta | No se sabe: pudo haberlo hecho | No cambia nada: se responde el error del proveedor y el dueño puede intentarlo otra vez. Si nadie insiste, el job le dice otra vez al proveedor que la termine, así los dos dicen lo mismo |

Así nunca hay una suscripción que Tenshi cree viva y su proveedor termina, ni una que Tenshi termina y su proveedor sigue cobrando.

**Devolver un pago quita el saldo en que se convirtió.** `payment_credits` guarda, por cada pago, cuánto de él se volvió saldo. Devolver ese pago quita, en la misma transacción, el menor de tres números: lo que se devuelve, lo que se volvió saldo y el saldo que le queda al dueño. Vale igual para una devolución hecha en Tenshi y para una que avisa el proveedor (su panel), y un aviso que llega dos veces cuenta una.

| Una renovación de 56.00 que se volvió saldo | Saldo antes | Se devuelve | Saldo después |
|---|---|---|---|
| No se usó nada | 56.00 | 56.00 | 0.00 |
| En dos partes | 56.00 | 20.00 | 36.00 |
| 46.00 ya pagaron otra cosa | 10.00 | 56.00 | **0.00**, nunca menos; el registro de errores dice que 46.00 ya se habían usado |

Lo que ya se usó no se vuelve a cobrar solo: la plataforma lee el error y decide. Lo mismo cuando el saldo pagó al momento un cambio de plan.

**Una devolución se cuenta una vez, la avise quien la avise.** Un proveedor no dice «devolví 10.00»: dice «de este pago hay 25.00 devueltos». Antes de anotar algo nuevo, Tenshi cierra sus propias devoluciones que seguían sin respuesta, y solo el resto es una devolución hecha en el panel:

| Abiertas en Tenshi | El proveedor dice | Qué se anota |
|---|---|---|
| 10.00 y 15.00 | 25.00 en total | Las dos se cierran como hechas. Nada nuevo: 25.00 |
| 10.00 | 25.00 en total (15.00 se hicieron en su panel) | Se cierran los 10.00 y se agregan 15.00: 25.00 |
| 10.00 | 10.00 en total | Se cierran los 10.00 |
| 15.00 y 15.00 | 15.00 en total, y solo conoce la segunda | Se cierra la segunda. La primera sigue abierta, y la conciliación la cierra como no hecha: 15.00 |

Cuando el número se puede leer de más de una forma, se le pregunta al proveedor por cada devolución abierta. Después de eso, o si no puede contestar, se cierran las más viejas que quepan. Lo devuelto del pago es siempre el total que dice el proveedor, nunca más, y una que ya se cerró no se vuelve a preguntar ni a contar.

**Un cambio sin pagar no traba a nadie.** Cuando su pago falla, se cancela o vence, el cambio se libera y el dueño puede pedir otro. El job libera los que estaban trabados antes de la 2.1.

*¿Cuál elijo?*

| Si quieres... | Haz esto |
|---|---|
| Devolverle su dinero a un cliente | Devuelve el pago. Lo devuelto deja de ser crédito, en el saldo y en un cambio posterior |
| Darle algo gratis a un cliente | Un cupón, o un plan de regalo ([3.11](#311-planes-de-cortesía-y-los-correos-de-cobro)). Ninguno se puede convertir en saldo |
| Pasar a un cliente a otro plan sin que pierda lo que pagó | `POST /me/subscription/change`: el tiempo que queda paga el plan nuevo en el mismo cobro |

**Una base que ya tenía clientes.** La migración `MoneyRules` escribe lo que se pagó por los periodos que no han terminado, con los pagos, los cobros de 0, los cambios y los periodos registrados:

- el periodo en curso, menos su cupón (una devolución se lee de su pago);
- los asientos agregados a la mitad, cada subida con su propio pago: una que se devolvió no vuelve como saldo;
- **los siguientes que se pagaron antes de tiempo, cada uno con su precio**: un cliente que pagó enero el 20 de diciembre conserva el crédito de los dos meses;
- cada periodo de un plan prepagado que no ha terminado;
- nada para un regalo o una prueba gratis, porque nadie pagó.

El saldo que una versión anterior dejó en una suscripción que terminó (ahí nunca se usaba) pasa a la actual **de la misma moneda**; sin una actual, espera la siguiente compra. Cuando esa suscripción la renueva un proveedor, el job `tenshi:subscriptions` la termina allá, porque el proveedor cobraría el precio completo y nunca usaría el saldo. Se puede correr otra vez: lo que ya está escrito no se escribe dos veces.

**Lo que no hace.** Una devolución no quita el saldo que ya se usó: el registro de errores dice cuánto, y decide una persona. Una devolución que el proveedor no confirmó no cuenta hasta que la confirme. Un plan de por vida no devuelve nada al cambiarlo. Cancelar desde la plataforma, o dar un plan de regalo, no convierte en saldo los días que quedan: devuelve el pago si eso es lo que quieres.

Migración `MoneyRules`: las tablas `period_payments`, `payment_credits` y `provider_subscription_endings` y la columna `subscription_changes.paid_up_to`. Registra lo que se pagó por los periodos que no han terminado, pasa el saldo de las suscripciones terminadas (mira arriba) y no borra nada.

| Archivo | Qué mirar |
|---------|-----------|
| `test/e2e/MoneyAtTheProvider.e2e.test.ts` | una tarjeta rechazada y luego otra que paga en la misma página, lo que no se puede entregar es saldo, el proveedor deja de cobrar en todos los finales, y se le pide hasta que confirme |
| `test/e2e/MoneyPurchaseOrder.e2e.test.ts` | otro precio del plan comprado durante su prueba gratis (aprobado antes de que termine, después, y con un mes pagado en medio), y dos compras aprobadas en los dos órdenes |
| `test/e2e/MoneyNothingToPay.e2e.test.ts` | el periodo siguiente que cubre un saldo o un cupón: se renueva solo, sus avisos no piden nada, y los casos que siguen como antes |
| `test/e2e/MoneyLatePayments.e2e.test.ts` | la renovación pagada después de que la empresa subió, dos cambios pagados desde el mismo punto, un pago aprobado durante una suspensión |
| `test/e2e/MoneyCancelAtTheProvider.e2e.test.ts` | cancelar al final y deshacerlo, por el dueño, la plataforma y el cierre: qué se le dice al proveedor, y quién renueva cuando él no puede |
| `test/e2e/MoneyFormsAndRefunds.e2e.test.ts` | otra forma de pagar el mismo plan, un plan de por vida, y la devolución de un pago que se volvió saldo (en Tenshi, desde el proveedor, dos veces, en el mismo instante); las devoluciones sin respuesta y el total que dice el proveedor |
| `test/e2e/MoneyOfTheOwner.e2e.test.ts` | el crédito con un cupón, una devolución, asientos y saldo usado; un cambio pagado tarde; el saldo que va con el dueño; veinte subidas chicas; el cambio sin pagar; los pagos manuales que decide la plataforma |
| `test/e2e/PurchaseQuote.e2e.test.ts` | la cotización y el pago de la compra con el mismo número (asientos, cupón, saldo, prueba, otra moneda), los mismos errores, y `next_charge` cuando renueva el proveedor |
| `test/e2e/MoneyRulesMigration.e2e.test.ts` | las filas que una versión anterior no escribía, rehechas por la migración iguales a las que escribe el código, y su saldo pasado una sola vez |
| `test/e2e/MoneyRenewals.e2e.test.ts` | el periodo y su pago juntos, cancelar un pago que ya se había cobrado, las renovaciones del proveedor, sus fechas, el aviso atrasado de un fallo |
| `test/unit/PaidPeriods.test.ts` | lo que se pagó por un periodo y lo que queda de eso |
| `test/unit/PaymentEffect.test.ts` | lo que hace un pago cuando llega: empieza, renueva o reemplaza la suscripción, o es saldo |

### 3.16 Lo que puede incluir un plan, por su nombre

Nadie tiene que saberse un código de memoria para hacer un plan. **Cada módulo declara lo que le pide a un plan**, con su nombre y una línea en cada idioma, y el editor de planes de la plataforma muestra la lista: las funciones como interruptores por grupo, los límites como números que dicen qué significa el campo vacío, y los tipos de créditos.

| De dónde sale | Qué es |
|---|---|
| `planFeatures`, `planLimits`, `creditTypes` de `defineModule` | Lo que declaran los módulos encendidos. Los de Tenshi escriben sus textos en `tenshi/data/json/i18n/plans.<idioma>.json`. |
| `FEATURE_FLAGS` de la configuración | Un plan también puede incluir un interruptor: aparece en «De tu app» con su `DESCRIPTION`. |
| Los planes que existen | Un código que un plan ya tiene y nadie declara **no se pierde nunca**: sale con `declared: false`, aparte. |

`GET /plan/options` (permiso `plan.get_all`, textos según `Accept-Language`) lo responde:

```json
{
  "groups": [{ "key": "company", "name": "La empresa y su marca" }],
  "features": [{ "code": "branding", "name": "Su logo y sus colores", "description": "…", "group": "company", "declared": true, "available": true }],
  "limits": [{ "metric": "uploads.max_file_mb", "period": "lifetime", "name": "Archivo más grande, en MB", "when_empty": "default", "default_value": 25, "max": null, "…": "…" }],
  "credit_types": [{ "type": "ai", "name": "Créditos de IA", "…": "…" }]
}
```

`available: false` significa que la configuración del proyecto no lo usa ahora (los dominios propios están apagados, los webhooks son para todos los planes…), así que no cambia nada en un plan: el editor lo ofrece solo en un plan que ya lo tiene. `when_empty` dice qué significa un plan **sin** ese límite: `unlimited` (sin límite), `none` (no está incluido) o `default` (el valor de la configuración).

**Tu aplicación declara los suyos** en su módulo, y lo demás viene solo: el editor lo lista, y la página de precios, la de uso y los avisos usan su nombre en el idioma de quien lee.

```ts
export const matchesModule = defineModule({
    name: "matches", version: "1.0.0", description: "…",
    planFeatures: [{
        code: "priority_matching",                       // lo que pregunta requireFeature("priority_matching")
        texts: { en: { name: "Priority matching", description: "First in the line." }, es: { name: "Prioridad en las partidas" } },
    }],
    planLimits: [{
        metric: "matches_per_week",                      // lo que cuentan spendQuota o requireQuota; el final dice el periodo
        texts: { en: { name: "Matches" } },
        // whenEmpty: "unlimited" (el valor por defecto), "none" o "default" con defaultValue: () => number
    }],
    creditTypes: [{ type: "sms", texts: { en: { name: "Text messages" } } }],
});
```

El inglés es obligatorio y es lo que lee un idioma sin su texto. `group` lo pone en otro grupo (`company`, `connections`, `files`, `ai`, `app`, o uno tuyo) y `available: () => boolean` dice cuándo cuenta. Una declaración mal hecha detiene el arranque y dice el nombre del módulo. `GET /plans`, `GET /me/subscription` y `GET /me/usage` traen los mismos nombres (`feature_names`, y `name` en cada límite y crédito).

**Declarar un límite no lo hace cumplir**: la ruta tiene que contar. Con `--plan-limit` el generador escribe las dos cosas; en una ruta tuya, mira [Cuotas](#3-cómo-funciona-por-dentro). Un ejemplo completo está en [Modelos de SaaS 2.5](../SAAS-MODELS.md#25-una-empresa-con-sus-propias-marcas). Una función es una línea en la ruta, y quien no la tiene en su plan recibe un `404`: `this.router.get("/reports", requireFeature("reports"), handler)`, de `@TenshiJS/middlewares/FeatureFlagMiddleware`. Los periodos de un límite (`_per_day`, `_per_week`, `_per_month`) empiezan a medianoche **UTC**; la web muestra ese momento en `PLANS.TIMEZONE`.

> **¿Cuál elijo?** Una **función** cuando un plan la tiene o no la tiene (reportes, tu propio dominio). Un **límite** cuando todos los planes lo tienen y los grandes tienen más (personas, exportaciones). Un **tipo de créditos** cuando cada uso te cuesta plata y quieres vender más (IA, SMS).

### 3.17 Una sola moneda para todo el proyecto

Cada precio de un plan, paquete de créditos y cupón con monto está en **una sola moneda**, la del proyecto: `PAYMENTS.CURRENCY`, dólares estadounidenses (`USD`) por defecto. Los formularios de la plataforma la muestran como texto y nunca ofrecen otra: `GET /app/capabilities` le dice a la web cuál es (`billing.currency`).

- **Un cliente paga con cualquier tarjeta.** Un cliente en Costa Rica tiene una tarjeta en colones: el proveedor cobra 7,00 dólares y el banco del cliente los pasa a colones en su estado de cuenta. Es la forma de cobrar de un SaaS que vende en muchos países: GitHub, por ejemplo, cobra en dólares en todas partes.
- **Los precios en la plata de cada cliente son un ajuste del proveedor, no de Tenshi.** Algunos proveedores pueden mostrar el precio en la moneda local y convertir por debajo, por ejemplo el [Adaptive Pricing](https://docs.stripe.com/payments/checkout/adaptive-pricing) de Stripe. Lo activas en el proveedor: Tenshi sigue cobrando y contando en su única moneda.
- **La API.** `currency` puede faltar en `POST /plan_price/add`, `PUT /plan_price/edit`, `POST /credit_pack/add` y `POST /coupon/add` (un cupón de monto): es la del proyecto. El mismo código en mayúsculas o minúsculas se acepta. Otra se rechaza con `400`, un mensaje que dice por qué y `data.errors` `[{ "field": "currency", "code": "invalid", "params": { "currency": "USD" } }]`. Las respuestas siguen trayendo su `currency`.
- **Cambiarla.** `PAYMENTS.CURRENCY` se lee en vivo. Lo que se vendió antes sigue en su moneda (nada se convierte): sus suscripciones se renuevan en ella y el saldo de un dueño en cada moneda queda aparte ([3.15](#315-el-dinero-cuadra-siempre)). Los precios, paquetes y cupones nuevos van en la nueva, así que elígela antes de vender.

```bash
curl -X POST http://localhost:3000/plan_price/add -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "plan_id": 140, "amount": 700, "interval": "month" }'
# "currency": "USD" en la respuesta: 700 = 7,00 dólares al mes
```

> **¿Cuál elijo?** Deja `USD` cuando tus clientes están en varios países, o cuando todavía no lo sabes: es lo que ya pagan por otros programas. Elige tu moneda local (`CRC`, `MXN`, `EUR`…) solo cuando todos tus clientes pagan en ella, por ejemplo un SaaS para los comercios de un país con un proveedor de ese país.

## 4. Por qué se hizo así

- **El catálogo es dato, no configuración.** Un cambio de precio en un archivo JSON necesita un despliegue y no se puede auditar ni lo puede hacer un admin. En tablas queda auditado y en vivo. Costo: una caché con una marca de invalidación, y reglas como "un precio usado nunca se edita", porque los clientes antiguos deben conservar lo que compraron.
- **Enteros en unidades menores, `BigInt` en el medio.** `0.1 + 0.2` no es `0.3`. Un monto por milisegundos puede pasar el rango seguro de un número. Así el prorrateo es exacto al centavo y nunca da un centavo que no se pagó (el crédito se redondea **hacia abajo**, y sale de lo que se pagó, no del precio de lista: [ADR 0033](../adr/0033-money-that-came-in-is-never-lost.md)).
- **El dueño es un concepto, no un usuario.** `current_owner` es el usuario en `single` y la organización en `multi`, así que las mismas tablas sirven en los dos modos ([ADR 0003](../adr/0003-same-schema-single-and-multi-tenant.md)). Una suscripción por usuario haría imposible "mi equipo tiene el plan Pro".
- **La cuota dentro del `UPDATE`.** "Leer el contador, comparar y luego escribir" tiene una condición de carrera: dos peticiones leen 49 y las dos escriben 50. Poner `used + n <= limit` en el `WHERE` del `UPDATE` deja que decida la base de datos.
- **Una prueba por dueño, garantizada por una llave única.** Una revisión en código ("¿este usuario tuvo una prueba?") es una carrera cuando las peticiones son paralelas; el índice único no lo es. Descartado: una prueba por plan (un usuario podría probar todos los planes gratis).
- **Un cupón bloquea su propia fila.** La alternativa es "contar los canjes y luego insertar", lo que deja que 10 peticiones paralelas vean todas 2 de 3. Costo: los canjes del mismo cupón esperan unos a otros, lo cual está bien para una acción poco frecuente.
- **Billing nunca habla con Stripe ni PayPal.** Le pide a `payments`, así que billing se puede probar con el proveedor falso, y payments sirve a otros propósitos (mira `registerPaymentPurpose` del módulo).

## 5. Qué protege

- **Dobles cobros y dobles cambios**: la Idempotency-Key obligatoria más filas únicas ([ADR 0005](../adr/0005-mandatory-idempotency-key.md)).
- **Manipulación del precio**: el monto nunca se lee de la petición; un `amount` en el cuerpo no cambia nada.
- **Consumo en exceso**: cuotas atómicas con 30 peticiones en paralelo.
- **Abuso de cupones**: límites totales y por dueño exactos con 10 peticiones a la vez, vencimiento, restricción por plan y precio, y un cupón canjeado no se puede borrar (`409`).
- **Fugas entre organizaciones**: la suscripción, los contadores, las pruebas, los cambios, los períodos y los canjes son tablas por tenant; la suscripción de otra organización responde `404`, también por las rutas de admin.
- **Estados huérfanos**: una prueba gratis, una renovación fallida y un plan prepaid vencido tienen todos un estado explícito (`trialing`, `past_due`, `expired`).
- **Disputas por redondeo**: el crédito es `floor`, así que la empresa nunca reembolsa un centavo que no cobró.
- **Dinero sin dueño**: un pago que ya no se puede entregar es saldo de su dueño, con su recibo y un error en el log; una suscripción que termina en Tenshi termina también en el proveedor.
- **Error común evitado**: guardar precios como números de punto flotante.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---------|------------|
| `test/e2e/BillingPlans.e2e.test.ts` | `the admin creates plans and prices (a customer gets 403); every change is audited; a used price answers 409`; `a free trial is given once per account: 10 requests at the same time give 1, and canceling does not give another`; `10 redemptions of a coupon with 3 places at the same moment: exactly 3 enter; the discount is taken off the charge`; `a change of plan: 10 identical requests give 1 change and 1 payment, the prorated charge is exact; a downgrade waits for the end`; `a period publishes billing.period_started once, with its own id`. |
| `test/unit/BillingProration.test.ts` | `the unused part of the period is rounded down, never more than what was paid`; `upgrade = more per unit of time, compared crossing the products`; las pruebas del calendario (`end of month, 29 February...`); `a percent is rounded down to whole cents`. |
| `test/e2e/BillingMulti.e2e.test.ts` | `the owner of A buys the plan of A; a member without organization.billing cannot pay; B does not see it`; `the counters are of the organization...`; `the coupons redeemed are of the organization...`. |
| `test/integration/Billing.test.ts` | `30 requests at the same time never go over the limit (the limit is in the condition of the UPDATE)`; `maintenance: canceled at the end, renewal queued with a saved method, past_due without one, expired after the grace days`. |
| `test/integration/BillingPeriods.test.ts` | `a prepaid subscription: its next period starts by itself until what is paid ends, then it expires...` y `a lifetime subscription never ends...`. |
| `test/integration/PlansCatalog.test.ts` | `a used price is never edited: archive it and create a new one beside it; a used plan is never deleted`. |
| `test/unit/BillingBasics.test.ts` | `the calendar (UTC)`: semanas ISO a través del año nuevo y las reglas de fin de mes; `quotas: the service and requireQuota`. |

## 7. Para entrevistas

**P:** ¿Por qué guardar el dinero como enteros?
**R:** El punto flotante no puede representar exactamente la mayoría de los decimales, y los errores se acumulan. Los enteros en la unidad más pequeña (centavos) son exactos. Tenshi también usa `BigInt` en el prorrateo porque un monto por un tiempo en milisegundos puede pasar el rango de enteros seguros de un número de JavaScript.

**P:** ¿Cómo cobras de forma justa cuando un cliente mejora su plan a mitad de mes?
**R:** Calculas el crédito por el tiempo sin usar de lo que se **pagó** (`floor(paid × unused / period)`: con el precio de lista, un cupón o una devolución serían dinero que nadie pagó), empiezas un período nuevo ahora y cobras `precio nuevo − crédito`. El crédito se redondea hacia abajo para que la empresa nunca devuelva dinero que no cobró; un crédito mayor que el precio pasa a ser saldo para el siguiente cobro.

**P:** Diez peticiones canjean un cupón al que le quedan 3 lugares. ¿Cómo haces que ganen exactamente 3?
**R:** Bloqueas la fila del cupón con `SELECT ... FOR UPDATE`, revisas los dos límites e insertas el canje en la misma transacción. Las demás peticiones esperan el bloqueo y luego ven que ya no quedan lugares. Contar primero e insertar después dejaría pasar a todas.

**P:** ¿Cómo das una prueba gratis solo una vez?
**R:** Con una tabla con una llave única sobre el dueño. El primer insert gana aunque corran 10 peticiones a la vez; las demás chocan con la restricción única. Una revisión en el código de la aplicación tendría una condición de carrera.

**P:** ¿Por qué el "dueño" de una suscripción no es simplemente el usuario?
**R:** En una app B2B el plan pertenece a la empresa. Tenshi guarda `current_owner`: el usuario en modo single, la organización en modo multi, así que el mismo código y las mismas tablas sirven a los dos y los miembros comparten el plan y la cuota.

## 8. Pruébalo tú

El dinero y el calendario son funciones puras, así que esto no necesita base de datos:

```bash
npx jest test/unit/BillingProration.test.ts test/unit/BillingBasics.test.ts
```

Observa `the unused part of the period is rounded down, never more than what was paid` y `end of month, 29 February and counts of day, week, month and year` en la lista de pruebas que pasan.

Luego, con la app en marcha (`npm run dev`, proveedor `fake` activo, que es el caso en la configuración de ejemplo): llama a `GET /plans`, suscríbete a `pro` con `payment_method_token: "fake_tok_success"` y una `Idempotency-Key` nueva, y llama a `GET /me/subscription` y `GET /me/usage`. Repite el mismo `POST` con la **misma** llave y el mismo cuerpo: obtienes el mismo pago, no un segundo cobro. Cambia un campo del cuerpo y deja la llave: `422`.

---
**Anterior:** [Multi-tenant (organizaciones)](multi-tenant.md) · **Siguiente:** [Pagos y conciliación](payments.md) · **Índice:** [Índice de la documentación](../README.md)
