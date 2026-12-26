# Créditos de IA

> **Módulos cubiertos:** `credits`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 14 min
> English: [original](../../en/modules/credits.md)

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

Llamar a un modelo de IA cuesta dinero real, así que un SaaS necesita limitar cuánto puede gastar cada cliente. El módulo `credits` le da a cada dueño (un usuario, o una organización en modo multi-tenant) una **billetera** de «créditos de IA». Antes de cada llamada de IA, Tenshi **retiene** algunos créditos, y después de la llamada **cobra** lo que realmente se usó.

Si la billetera está vacía, la llamada se rechaza con HTTP **402 Payment Required** y el modelo nunca se llama. Los créditos vienen del plan de la suscripción (cada periodo de facturación), de paquetes comprados con el [módulo de pagos](payments.md), o de un admin.

## 2. Un ejemplo pequeño y completo

Un usuario nuevo no tiene créditos. El módulo viene apagado por defecto: actívalo con `MODULES.credits = true` en `tenshi-config.json` (depende de `billing`), corre las migraciones y reinicia.

**Paso 1. La billetera está vacía.**

```bash
curl http://localhost:3000/me/credits \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "owner": { "type": "user", "id": "1ef469bf-877e-4a9a-b78f-897a81b1afb8" },
    "balance": 0,
    "reserved": 0,
    "available": 0,
    "total": 0,
    "expiring_soon": []
  },
  "info": "Get Entry Successful"
}
```

| Campo | Significado |
|---|---|
| `owner` | Quién es el dueño de la billetera: `user`, u `organization` en modo multi-tenant. |
| `balance` | Todos los créditos que tiene el dueño, incluidos los que están retenidos en este momento. |
| `reserved` | Créditos retenidos por llamadas de IA que están corriendo. |
| `available` | `balance - reserved`: lo que todavía se puede gastar. |
| `total` | De cuánto son parte los disponibles, para dibujar «quedan 820 de 1.000»: los créditos que se dieron para este periodo, usados o no, más los paquetes a los que todavía les queda algo. Lo que se usó a crédito (el uso extra) no cuenta. |
| `expiring_soon` | Créditos que vencen dentro de `CREDITS.EXPIRING_SOON_DAYS` (`[{ credits, expires_at }]`). |
| `low` | Si ya se usó la mayor parte de los créditos (`CREDITS.LOW_NOTICE_PERCENT`, 80 %): la pantalla avisa con la misma regla que el aviso. |
| `paid_by_agency` | Casi siempre `null`. En el espacio de un cliente cuyos créditos paga la agencia, el nombre de la agencia: entonces `balance`, `reserved`, `available` y `total` son `null` ([más abajo](#los-clientes-de-una-agencia)). |

**Paso 2. Una llamada de IA sin créditos se rechaza.**

```bash
curl -X POST http://localhost:3000/ai/chat \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "message": "Hello" }'
```

```json
{
  "status": { "id": 18, "message": "Payment Required", "http_code": 402 },
  "data": { "reason": "insufficient_credits" },
  "info": "This needs 5 AI credits and 0 are available: buy a pack (GET /me/credits/packs) or wait for the next period of the plan"
}
```

El `info` dice qué hacer, para las personas. Un cliente muestra un botón «comprar créditos» cuando `data.reason` es `insufficient_credits`: el texto puede cambiar o traducirse, el código no (decidir por un código estable es el estándar de la industria en errores de API). Toda forma de quedarse sin créditos lo responde: una llamada de IA, una corrida de un agente, las rutas de créditos, `requireCredits(n)` y `.requireCredits(n)`. La tabla completa de razones está en [billing, llamadas rechazadas](billing.md).

**Paso 3. Un admin agrega créditos.** La llamada necesita un encabezado `Idempotency-Key` (ver [idempotencia](../GLOSSARY.md#idempotency)): enviar la misma petición dos veces agrega los créditos una sola vez.

```bash
curl -X POST http://localhost:3000/credits/wallets/user/<user-id>/adjust \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" \
  -H "Idempotency-Key: gift-2026-001" -H "Content-Type: application/json" \
  -d '{ "amount": 5000, "reason": "welcome gift" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "entry": {
      "id": 1302,
      "type": "adjust",
      "amount": 5000,
      "balance_after": 5000,
      "reserved_after": 0,
      "available_after": 5000,
      "reason": "welcome gift",
      "reference": "admin:7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "created_date": "2026-11-30T00:04:47.000Z"
    },
    "credits": {
      "owner": { "type": "user", "id": "1ef469bf-877e-4a9a-b78f-897a81b1afb8" },
      "balance": 5000, "reserved": 0, "available": 5000, "total": 5000, "expiring_soon": []
    }
  },
  "info": "Credits adjusted"
}
```

| Campo | Significado |
|---|---|
| `entry.type` | El tipo de movimiento (`adjust` aquí). |
| `entry.amount` | Número con signo: positivo suma, negativo resta. |
| `balance_after`, `reserved_after`, `available_after` | Los números de la billetera justo después de esta fila. |
| `entry.reference` | De dónde vino: `admin:<id>`, `reservation:<id>`, `ai_usage:<id>`, `payment:<id>`. |
| `credits` | La billetera después del cambio (misma forma que `GET /me/credits`). |

**Paso 4. El mismo chat ahora funciona, y el ledger cuenta lo que pasó.**

```bash
curl "http://localhost:3000/me/credits/history?size=10" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "rows": [
      { "id": 1306, "type": "consume", "amount": -1, "balance_after": 4999, "reserved_after": 0, "available_after": 4999,
        "reason": "chat fake/fake-chat", "reference": "ai_usage:2792", "created_date": "2026-11-30T00:04:47.000Z" },
      { "id": 1305, "type": "release", "amount": 5, "balance_after": 5000, "reserved_after": 0, "available_after": 5000,
        "reason": "chat fake/fake-chat", "reference": "reservation:295", "created_date": "2026-11-30T00:04:47.000Z" },
      { "id": 1303, "type": "reserve", "amount": -5, "balance_after": 5000, "reserved_after": 5, "available_after": 4995,
        "reason": "chat", "reference": "reservation:295", "created_date": "2026-11-30T00:04:47.000Z" },
      { "id": 1302, "type": "adjust", "amount": 5000, "balance_after": 5000, "reserved_after": 0, "available_after": 5000,
        "reason": "welcome gift", "reference": "admin:7e4d560b-5d2a-4fde-8965-f499f36e1ebf", "created_date": "2026-11-30T00:04:47.000Z" }
    ],
    "pagination": { "total": 4, "page": 1, "size": 10, "total_pages": 1 }
  },
  "info": "Get Entries Successful"
}
```

Léelo de abajo (lo más antiguo) hacia arriba (lo más nuevo). La llamada **reservó** 5 créditos (la estimación), luego los **liberó** y después **consumió** 1 (lo que el modelo realmente usó). El saldo pasó de 5000 a 4999. Esta es toda la idea en cuatro filas.

**El pago de una compra.** Cada fila trae `payment`: `null`, salvo una fila `purchase` (un paquete comprado), que trae el pago con que se compró, para que el historial diga "comprado con la Visa terminada en 4242" y abra su recibo sin otra petición por fila (toda la página se lee en una consulta):

```json
{ "id": 1290, "type": "purchase", "amount": 500, "reference": "payment:812", "action": null,
  "payment": { "id": 812, "reference": "pay_8f2c...", "amount": 150, "amount_display": "1.50", "currency": "USD", "status": "succeeded",
               "method": { "type": "card", "brand": "visa", "last4": "4242" }, "receipt_id": 77 } }
```

| Campo | Qué es |
|---|---|
| `amount`, `currency` | Unidades menores y el código ISO, como en `GET /me/payments` (`150` + `USD` = 1,50 dólares). `amount_display` es el texto que escribe `/me/payments` (`"1.50"`). |
| `status` | El pago hoy: una compra reembolsada dice `refunded` o `partially_refunded`. |
| `method` | La tarjeta o billetera que pagó (`type` `card` o `wallet`, `brand`, `last4`), con la misma forma que `subscription.payment_method`; `null` cuando el proveedor no lo dijo (una transferencia). |
| `receipt_id` | El id que reciben `GET /me/receipts/get?id=` y `GET /me/receipts/pdf?id=`. `null` sin recibo, y cuando quien mira no puede leer los recibos (multi-tenant: sin `organization.billing`). La billetera del admin lo muestra siempre (`GET /payments/{id}/receipt`). |

Otras rutas del módulo (el admin también las gestiona con el CRUD de siempre: `/credit_pack/*`, `/ai_credit_rate/*`):

| Ruta | Quién | Qué |
|---|---|---|
| `GET /me/credits/packs` | cualquier usuario | Los paquetes a la venta (`name`, `credits`, `price` en unidades menores, `currency`). |
| `GET /me/credits/packs/:id/quote` | los mismos que la compra | Lo que cobraría ahora esa compra: `price`, `discount` (del cupón ya canjeado, `coupon_code`) y `total`, cada uno con su texto. No compra nada. |
| `POST /me/credits/packs/:id/purchase` | cualquier usuario (`organization.billing` en multi-tenant) | Inicia un pago por un paquete. `Idempotency-Key` obligatoria. |
| `GET /credits/wallets/:ownerType/:ownerId` | `credits.read` | Cualquier billetera y su ledger. |
| `POST /credits/wallets/:ownerType/:ownerId/adjust` | `credits.adjust` | Suma o resta créditos; siempre auditado (`credits.adjusted`). |

## 3. Cómo funciona por dentro

Tres ideas: una **billetera**, un **ledger de solo inserción** («append-only»: las filas solo se insertan, nunca se editan) y **lotes** (de dónde vinieron los créditos y cuántos quedan en cada uno).

```mermaid
sequenceDiagram
    participant C as Cliente
    participant AI as AIClient
    participant M as Medidor de créditos
    participant W as Billetera (con bloqueo)
    participant P as Proveedor del modelo
    C->>AI: POST /ai/chat
    AI->>M: reserve(estimación)
    M->>W: bloquea la billetera, ¿available >= estimación?
    alt no alcanza
        M-->>C: 402, al proveedor nunca se le llama
    else alcanza
        M->>W: reserved += estimación (ledger: reserve)
        AI->>P: llama al modelo
        P-->>AI: respuesta + tokens usados de verdad
        AI->>M: settle(uso real)
        M->>W: libera la reserva, consume el costo real (ledger: release, consume)
        AI-->>C: 200 respuesta
    end
```

Paso a paso:

1. **Estimar.** Antes de la llamada, el peor caso: los tokens que como mucho puede tener su entrada (sus bytes UTF-8, más un poco por cada mensaje y por la llamada) y su `max_tokens`, convertidos a créditos con la tarifa del modelo. El costo real nunca es mayor (regla 3 de «Nunca a pérdida», abajo).
2. **Reservar.** En **una transacción** se bloquea la fila de la billetera (`SELECT ... FOR UPDATE`). Si `amount > balance - reserved`, Tenshi lanza `insufficient_credits`, que se convierte en el 402. Si no, se escribe una fila en `credit_reservations` y una fila `reserve` en el ledger.
3. **Llamar al modelo.** El proveedor responde con el uso real de tokens (una fila en `ai_usage`).
4. **Liquidar («settle»).** De nuevo en una transacción: se libera la retención (fila `release`) y se cobra el costo **real** (fila `consume`, con `reference = ai_usage:<id>`). Se redondea **hacia arriba**, así que una llamada con tokens nunca cuesta 0, y se limita a lo que hay disponible, así que el saldo nunca baja de 0.
5. **Si la llamada falla**, todo se libera. Si falla la liquidación misma, la llamada igual devuelve su respuesta; la reserva vence sola después de `CREDITS.RESERVATION_MINUTES` y el job `tenshi:credits` (cada 5 minutos) la libera.

**De dónde vienen los créditos**

- **Créditos del plan.** Cuando el módulo de billing inicia un periodo publica `billing.period_started`. El módulo entrega `plan_credits.ai` una vez por periodo (la llave del ledger es `period:<id>`, así que un evento repetido no suma nada). Usa la cola durable cuando el módulo `queue` está activo (ver [Cola y jobs](queue-and-jobs.md)).
- **El total de un paquete, antes de comprarlo.** `GET /me/credits/packs/:id/quote` hace la misma suma que la compra, así la pantalla muestra lo que se cobra. Un paquete de 19.99 con un cupón del 50 % ya canjeado: `price: 1999`, `discount: 999`, `total: 1000`. Un cupón limitado a planes o a precios no le quita nada a un paquete, y tampoco uno que dejaría nada por pagar: queda para otro cobro. Un paquete **no** usa el saldo del dueño (`owner_credit`), que es para su plan. *¿Cuál pregunto?* `GET /me/coupons/quote?code=&pack_id=` antes de canjear un cupón («¿qué haría?»), esta cuando ya está canjeado («¿cuánto pago?»).
- **Paquetes.** Los `credit_packs` son lo que vende el admin, siempre en la única moneda del proyecto (`PAYMENTS.CURRENCY`, ver [Una sola moneda para todo el proyecto](billing.md#317-una-sola-moneda-para-todo-el-proyecto)): `currency` puede faltar en `POST /credit_pack/add`, y otra se rechaza con `400`. Una compra inicia un pago con el propósito `credit_pack`; los créditos se agregan **dentro de la misma transacción** que marca el pago como exitoso, sin importar por qué vía se confirmó (ver [Pagos](payments.md)). Su nombre puede tener [una versión por idioma](i18n.md#tus-planes-paquetes-y-acciones-en-varios-idiomas), y `return_host` devuelve a quien compra al [dominio de una empresa](multi-tenant.md#39-dominio-propio).
- **Ajustes.** Un admin suma o resta créditos con una razón.

**Lotes y vencimiento.** Cada periodo o paquete se vuelve una fila de `credit_lots` con `remaining`. El consumo toma primero de los lotes que vencen antes. Con `CREDITS.ROLLOVER = false` (por defecto) los créditos de un periodo terminan con el periodo: el job escribe una fila `expire`. Un paquete vence `CREDITS.PACK_EXPIRY_MONTHS` después de su pago (12 por defecto; `0` = nunca); los ajustes nunca vencen.

**Solo los lotes de los paquetes.** Un plan gratis que usa un modelo de pago (`AI.FREE_PLAN_PAID_MODELS` "packs", ver [IA y agentes](ai-and-agents.md)) hace su reserva con `lot_source = "purchase"`: se reserva solo si los lotes de los paquetes tienen créditos libres suficientes, no se presta nada para ella, y el cobro sale solo de esos lotes. Los créditos del plan nunca pagan un modelo de pago en un plan gratis.

**Acumulación por plan.** Un plan puede guardar los créditos que un periodo no usó: `credits_rollover: { "ai": 1000 }` en `POST /plan/add` o `PUT /plan/edit` (y en el archivo de planes) es lo máximo que pasa al periodo siguiente. Cuando un periodo termina, el job mueve lo libre, hasta ese número contando lo que la billetera ya trae guardado, a un lote `rollover` que dura hasta el fin del mes siguiente; el resto vence (`expire`, con «N passed to the next period» en el motivo). Solo pasa mientras la suscripción está pagada y activa en ese plan, o en uno que da al menos los mismos créditos. Una prueba gratis, un periodo gratis, bajar de plan, cancelar o el fin del plan no guardan nada (`subscription.changed` downgrade, `subscription.canceled` inmediato y `subscription.expired` vencen los lotes `rollover`). `GET /plans` muestra `rollover_max` en cada crédito.

**Periodos de más de un mes.** Los créditos de un plan se dan cada mes: un precio anual da el primer mes al empezar el periodo y el job da los siguientes (claves `period:<id>:m<k>`, una vez cada una), y cada uno vence un mes después. **Las pruebas gratis** dan los créditos del plan solo mientras todos los modelos cuestan cero; con modelos de pago, los que paga `CREDITS.TRIAL_AI_BUDGET_USD` (0 por defecto: ninguno). `GET /ai/margins` muestra `trial_budget_usd` y `trial_credits_max`, el costo de conseguir un cliente, aparte del margen.

**Los créditos del plan gratis.** El plan con el que empieza todo el mundo (`is_default`) también puede dar créditos: se escriben en el plan, como en cualquier otro. Quien nunca pagó no tiene suscripción, así que su mes se cuenta desde el día en que se creó la empresa (sin empresas, el día de la persona): creada el 3 de noviembre, sus créditos llegan el 3 de cada mes. Una empresa nueva los tiene al instante; el job da los siguientes.

- *Una vez al mes, nunca dos*: el libro tiene la llave `free:<dueño>:<primer día>`, también con dos servidores a la vez.
- *No se acumulan*: lo que sobra termina con el mes, también con `CREDITS.ROLLOVER`. Un mes en que la plataforma estuvo apagada no se da después.
- *No en un mes en que un plan de pago ya dio créditos*: quien baja al plan gratis conserva lo que tenía, y los gratis empiezan con su siguiente mes. Subir y bajar no fabrica créditos.
- *No a los clientes que paga una agencia*: ellos tienen el plan de la agencia.
- *Ejemplo.* El número es el que el super admin escribe en cada plan: el plan gratis de ejemplo da `0`, y `0` lo apaga. Si el super admin escribe 50 en el plan gratis: una panadería se registra el día 3, usa 20 y el día 2 le quedan 30; el 3 vuelve a tener 50, no 80.

#### Los clientes de una agencia

Una agencia que paga el plan de sus clientes (`TENANCY.SUB_ACCOUNT_BILLING: "parent"`) también paga los créditos que ellos usan. Eso es `TENANCY.SUB_ACCOUNT_CREDITS: "shared"`, el valor por defecto: hay **una sola billetera, la de la agencia**, y todos los clientes la usan.

```text
Café Norte (cliente) le pregunta a la IA, 12 créditos  ->  la billetera de Agencia Horizonte: -12, «los usó Café Norte»
```

- **La agencia ve cuánto usó cada cliente** este mes (`GET /me/credits/clients`), y cada fila de su historial dice qué cliente la usó (`used_by`). Ella recibe los avisos (80 % usado, no queda ninguno), compra los paquetes y pone los topes.
- **El cliente no compra nada.** `GET /me/credits` responde `paid_by_agency` con el nombre de la agencia y ningún número de su billetera; el historial muestra solo lo que usó el cliente. Los paquetes, el pago automático y los topes responden `409 credits_paid_by_agency`. Cuando no queda ninguno, el `402` trae `paid_by_agency`, y la pantalla dice a quién pedirle.
- **Solo por quien paga la agencia.** Un cliente que paga lo suyo (`each`, o ya entregado) usa su propia billetera; todos los demás también. Quién paga se decide al apartar los créditos, con la billetera bloqueada, así que dos clientes a la vez nunca usan el mismo crédito.
- **Lo que vuelve, vuelve a donde salió**: una llamada que falló, o que costó menos de lo previsto, devuelve los créditos a la billetera que los pagó, aunque el cliente se haya entregado en el medio.
- **Sus propios créditos esperan.** Lo que un cliente compró antes se queda en su billetera para el día en que pague lo suyo.

**¿Cuál elijo?**

| Quieres | `TENANCY.SUB_ACCOUNT_CREDITS` | Ejemplo |
|---|---|---|
| Que la agencia revenda tu producto y pague una sola factura | `"shared"` (por defecto) | Como GoHighLevel: la agencia tiene 20 000 créditos para sus 12 clientes |
| Que cada cliente compre lo que usa, aunque la agencia pague el plan | `"own"` | El plan va en la factura de la agencia; la IA la paga quien la usa |

La pregunta es la misma en los dos casos: ¿a quién le llega la factura de la IA? Cambiar el interruptor no mueve créditos: desde ese momento, las llamadas las paga la otra billetera.

**Cuando se acaban los créditos: pagos automáticos.** Cada dueño puede elegir una forma para que su billetera pague sola, con su tarjeta principal (una que se pueda cobrar sola; transferencia y SINPE quedan para paquetes comprados a mano). `GET /me/credits/auto-pay` dice qué eligió y qué puede elegir; `PUT` elige, `DELETE` lo apaga, `POST /me/credits/auto-pay/retry` vuelve a cobrar lo que falló (multi-tenant: `organization.billing`; el miembro que elige paga los cobros). Cuando la empresa cambia de manos y su tarjeta principal era de quien se va, se apaga: el dueño nuevo la vuelve a encender con la suya ([pagos](payments.md#36-métodos-de-pago-guardados-principal-y-respaldo)).

- **Recarga automática** (`mode: "top_up"`, encendida para la plataforma por defecto con `CREDITS.AUTO_TOP_UP.ENABLED`): cuando los créditos disponibles bajan de `threshold`, se compra el paquete `pack_id`, como mucho `max_per_month` veces al mes (hasta `CREDITS.AUTO_TOP_UP.MAX_PER_MONTH`). Sigue siendo prepago: la plataforma no arriesga nada.
- **Extra con tope** (`mode: "overage"`, apagado por defecto con `CREDITS.OVERAGE.ENABLED`, y solo para planes con `credits_overage`): cuando se acaban los créditos, a una llamada se le presta lo que le falta (una fila `overage` del libro) hasta `overage_limit`, nunca más que el `overage_max` del plan. Se cobra al precio por crédito del paquete: un paquete cada vez que la deuda llega a sus créditos, y el resto cuando termina el mes. `max_loss_usd` dice cuánto le cuesta a la plataforma la IA del tope si nunca se paga, antes de encenderlo.
- **Un cobro que falla** lo pausa y le avisa al que paga (aviso y correo). Una recarga deja que la IA siga con los créditos que quedan; un extra adeudado también pausa la IA (`402`, `data.paused: "payment_failed"`) hasta que el reintento lo pague. Un cobro que el banco pide confirmar cuenta como fallido (no hay nadie para confirmarlo).
- **Las reglas**, que valida el código (y siguen las pantallas y las skills): una forma a la vez; la forma tiene que estar ofrecida (`409 auto_pay_unavailable`); una tarjeta principal que se pueda cobrar sola (`409 no_payment_method`); un paquete a la venta; `threshold` de al menos 1, `max_per_month` de 1 al máximo de la plataforma, `overage_limit` de 1 al máximo del plan (`400`). Solo un cobro va en camino a la vez, cada uno con su propia Idempotency-Key.

**¿Cuál elijo? (cuando se acaban los créditos)**

| Quieres | Elige | Riesgo para la plataforma |
|---|---|---|
| Que la IA se corte y el cliente compre un paquete a mano | nada (lo de cada cliente por defecto) | ninguno |
| Que el cliente nunca se quede sin créditos ni reciba una cuenta después | `top_up`: cuando quedan 200 compra 1 000, como mucho 3 al mes | ninguno: es prepago (así lo hacen OpenAI y Anthropic) |
| Un cliente grande que quiere pagar a fin de mes | `overage` con un `overage_limit` chico, en los planes que elijas | el costo del tope si la tarjeta falla (se muestra como `max_loss_usd`) |
| Transferencia o SINPE | paquetes a mano | ninguno: no se pueden cobrar solos |

**Los avisos de los créditos.** Nadie tiene que abrir una pantalla para enterarse. Cada uno va en la app y por correo, en el idioma de la persona:

| Cuándo | Aviso | Quién lo recibe |
|---|---|---|
| se acabaron los créditos de una empresa (evento `credits.exhausted`) | `CREDITS_EXHAUSTED`: cuántos quedan, cuántos hacían falta y qué hacer | los dueños y admins activos de la empresa |
| ya se usó la mayor parte de los créditos (evento `credits.low`) | `CREDITS_LOW`: cuántos quedan de cuántos | la misma gente; sin empresas, la persona |
| los créditos **comprados** vencen pronto (evento `credits.expiring`) | `CREDITS_EXPIRING`: cuántos y desde qué día | la misma gente; sin empresas, la persona |
| alguien llegó a un tope mensual | `CREDITS_CAP_REACHED` (abajo) | esa persona; el tope de toda la cuenta, también quien paga |
| falló la compra automática | `CREDITS_AUTO_PAY_FAILED` | quien la encendió y quien paga |

- **Se acabaron, una vez.** La primera llamada que no alcanza les avisa, y no se manda nada más hasta que entren créditos otra vez. No se manda mientras una compra automática viene en camino. Cuando hay una encendida pero no puede ayudar, el aviso dice por qué: llegó a su `max_per_month`, o a su `overage_limit`. El miembro que estaba usando la IA no recibe aviso, porque lo lee en la pantalla; el dueño estaba en otra parte. Sin empresas es la misma persona, así que no hay aviso.
- **Quedan pocos, una vez.** Al llegar a `CREDITS.LOW_NOTICE_PERCENT` (80; `0` = apagado) de los créditos que cuentan ahora (los del periodo y los paquetes que tienen algo). Solo se manda otra vez después de que volvió a haber suficientes. No se manda mientras una compra automática se encarga.
- **Vencen pronto, una vez por paquete.** `CREDITS.EXPIRY_NOTICE_DAYS` (30; `0` = apagado) dice cuántos días antes. De un paquete que dura 25 días se avisa en el último tercio de su vida, no el día en que se compra. Los paquetes que vencen juntos van en un solo aviso. Los créditos mensuales de un plan nunca se avisan: vuelven cada mes, y un aviso cada mes es ruido.
- *Ejemplo.* A una panadería le quedan 3 créditos y una pregunta necesita 12. El miembro que preguntó ve «no quedan créditos». El dueño recibe «La panadería se quedó sin créditos de IA» con un botón que abre los créditos de la panadería, aunque estuviera trabajando en otra empresa suya.

Todos los avisos de tu SaaS y cómo escribirlos con tus palabras: [qué avisos manda tu SaaS](notifications-and-email.md#qué-avisos-manda-tu-saas).

**Topes mensuales.** El dueño de una billetera decide cuánto se puede usar en un mes calendario (UTC), para que una persona o un mes nunca se gasten todo. `GET /me/credits/caps` le responde a cada persona su propio tope y lo que usó (`mine`); quien maneja la facturación (multi-tenant: `organization.billing`) también recibe el tope de toda la cuenta (`wallet`), los roles por debajo de su nivel (`roles`) y las excepciones de personas (`people`). `PUT /me/credits/caps { scope, subject, monthly_credits }` pone un tope; `monthly_credits: null` lo quita.

- **Toda la cuenta** (`scope: "wallet"`): todas las personas y todas las acciones juntas. En una billetera personal es el único tope (una persona que se limita a sí misma).
- **Cada persona de un rol** (`scope: "role"`, `subject` = el código del rol): lo que cada miembro del rol puede usar por su cuenta. `0` = el rol no usa créditos («sin IA»), ni siquiera un modelo que no cuesta nada.
- **Una persona** (`scope: "user"`, `subject` = el id de un miembro): una excepción que gana sobre el tope de su rol, más alta o más baja.
- **Quién puede poner qué**: solo roles y personas por debajo del nivel de quien lo pone (`403`), como en todo Tenshi; nadie se pone tope a sí mismo. `400` nombra el campo mal; `404`, un rol o una persona que no está en la empresa; `409 caps_unavailable` cuando la plataforma los apagó (`CREDITS.CAPS.ENABLED: false`).
- **Cómo se revisa**: antes de cada reserva, con la billetera bloqueada, así dos llamadas nunca deciden al mismo tiempo. «Usado» es lo que cobraron las llamadas del mes más lo que retienen las que están corriendo; una llamada que falló no usó nada. Una llamada cuya estimación pasaría un tope se rechaza antes de usar nada o de mandar algo a un modelo: `402` con `data: { reason: "credit_cap", cap: "wallet" | "person", source: "wallet" | "role" | "user", limit, used, resets_at }`, igual para la IA y para las acciones que cuestan créditos. Puede parar un poco antes del tope, nunca después.
- **Nada se corta a medias sin decirlo**: una corrida de agentes se pausa (`budget`, con el tope y cuándo vuelve a empezar) y a la persona se le avisa una vez al mes (aviso y correo, `CREDITS_CAP_REACHED`); el tope de toda la cuenta también le avisa a quien maneja la facturación. El evento `credits.cap_reached` lleva los mismos datos para los webhooks y tu propio código.

**¿Cuál elijo? (topes mensuales)**

| Quieres | Pon | Ejemplo |
|---|---|---|
| Que la empresa nunca gaste más que su presupuesto, pase lo que pase | `wallet`: el presupuesto de un mes | 2 000 créditos al mes para toda la panadería |
| Que cada vendedor tenga su parte, así una persona no se lo usa todo | `role` `sales`: 300 | cada persona de Ventas, 300 al mes |
| Que los clientes de un portal no usen IA | `role` `client`: 0 | «sin IA» para ese rol |
| Que una persona tenga más (o menos) que su rol | `user`: esa persona, 800 | Quien más la usa tiene 800 en vez de 300 |
| Sin límites: el saldo es el único límite | nada (lo de siempre) | un equipo pequeño que se tiene confianza |

Topes por rol con una excepción por persona es lo que hacen Microsoft 365 Copilot y GitHub Copilot para empresas; un presupuesto para toda la cuenta es lo que OpenAI y Anthropic ofrecen como límite de gasto mensual.

**¿Cuál elijo? (lo que se guarda)**

| Quieres | Configura | Ejemplo |
|---|---|---|
| Simple y predecible: cada mes empieza de cero | nada (`rollover_max` 0) | Adobe Firefly, Cursor |
| Que un cliente que pagó no pierda lo que no usó | `credits_rollover: { "ai": <los créditos de un mes> }`: como mucho el doble de un mes | ElevenLabs guarda hasta dos meses |
| Créditos que nunca vencen (una ley lo pide) | `CREDITS.ROLLOVER: true` y `CREDITS.PACK_EXPIRY_MONTHS: 0` | saldos prepagos en algunos países |
| Un plan anual que no se gaste el año en un día | nada: un precio anual da sus créditos cada mes | estándar de la industria |
| Una prueba con IA de pago | `CREDITS.TRIAL_AI_BUDGET_USD: 2` | dos dólares de IA por cliente nuevo |

**Tarifas.** `ai_credit_rates` dice cuántos créditos cuesta un millón de tokens (entrada, salida y, opcionalmente, entrada en caché). El orden de búsqueda es: el proveedor y modelo exactos, luego el proveedor con modelo `*`, luego `*` con el modelo, y por último la fila por defecto `*`/`*` (sembrada con 250/1250, no se puede borrar). Es un punto de partida para un modelo barato: una pregunta cuesta cerca de 1 crédito, y una que usa la app cerca de 2. Un modelo más caro necesita su propia fila, o sus tokens se venden por debajo de lo que cuestan: `GET /ai/margins` la sugiere (`min_rate`), y un modelo sin su margen queda bloqueado. El editor de tarifas elige de listas: `GET /ai_credit_rate/options` (el permiso de `get_all`) responde cada proveedor que Tenshi conoce y, para cada uno, los modelos que usan los perfiles de IA de la app (`configured: true`, primero) y los que ya tienen tarifa; `*` no se lista, la pantalla dice «todos los proveedores» y «todos los modelos» con palabras.

**Reembolsos.** Un reembolso del pago de un paquete retira la misma proporción de créditos que la proporción de dinero reembolsado, redondeada hacia arriba, pero nunca más de lo que queda sin usar de ese paquete y nunca más de lo que hay disponible ahora.

**Pausa por porcentaje.** El hook `setReservationCheck` corre antes de cada reserva, con la billetera bloqueada. `tenshi/credits/CreditBudget.ts` lo usa para que una ejecución larga de agente («agent run») se pause antes de usar más de `AI.CREDITS.PAUSE_AT_PERCENT` (90) de los créditos del periodo.

**Proteger una ruta.** `RequestHandlerBuilder.requireCredits(n)` (o el middleware `requireCredits(n)`) responde 402 antes de hacer trabajo si hay menos de `n` créditos disponibles. Solo comprueba; las llamadas de IA reservan y cobran por su cuenta.

**Cobrar créditos por cualquier acción.** Los créditos no son solo para la IA: cualquier acción de tu aplicación puede tener un precio, como un contacto revelado en Apollo o una imagen en Midjourney. Ponle precio a lo que te cuesta dinero cada vez. Un archivo no: un PDF o un Excel lo escribe el código, ningún modelo trabaja en él, así que cuesta 0 créditos (los [reportes](reports.md) de Tenshi no cobran nada por los suyos); para limitar cuántos, usa una cuota del plan.

El ejemplo es «Escribir la descripción de un producto»: la persona toca un botón en el formulario de un producto, la IA escribe el texto, y siempre cuesta 5 créditos, sin importar qué tan larga sea la respuesta. Tres pasos, de punta a punta:

1. **Declara la acción** en el archivo de rutas de tu módulo, en el nivel superior (así existe antes de que el arranque siembre los precios). El código nunca cambia; el precio es solo el inicial:

```ts
import { declareCreditAction } from "@TenshiJS/credits/CreditActions";

export const PRODUCT_DESCRIPTION = declareCreditAction({
    code: "product_description", credits: 5, name: "Write a product description",
    description: "The AI writes the text of one product",
    // Opcional: quien lee en español ve «Escribir la descripción de un producto (5 créditos)»; los demás, los textos de arriba
    translations: { es: { name: "Escribir la descripción de un producto", description: "La IA escribe el texto de un producto" } },
});
```

2. **Cóbrala en la ruta** con el builder (se revisa después del permiso) o con el middleware (después de `StartMiddleware`):

```ts
this.router.post("/products/describe", (req: Request, res: Response) =>
    controller().describe(new RequestHandlerBuilder(res, req).setMethod("describeProduct").spendCredits(PRODUCT_DESCRIPTION.code).build()));
// o: this.router.post("/products/describe", spendCredits("product_description"), handler);
```

   El precio ya paga el modelo, así que la llamada a la IA lo dice con `free`: sus tokens se miden (`ai_usage`) y no se cobran encima del precio.

```ts
import { coveredByAction } from "@TenshiJS/credits/SpendCredits";

// res: reqHandler.getResponse()
const answer = await getAIClient().chat({ messages }, { purpose: "product_description", userId, free: coveredByAction(res) });
```

   `coveredByAction(res)` es `true` mientras el precio de la acción está reservado. Si la plataforma apaga la acción, o la pone en `0`, no se reserva nada, dice `false`, y los tokens se cobran como en cualquier llamada de IA. Sin un pedido (un job), `spendCreditsFor(userId, "product_description", credits => ...)` le da al trabajo lo que se reservó: `free: credits > 0`.

3. **Eso es todo.** Antes del trabajo se **reserva** el precio (dos pedidos a la vez nunca pasan los dos con créditos para uno). Una respuesta `< 400` lo **cobra**: una fila `consume` del ledger con el nombre de la acción, y `GET /me/credits/history` dice `action: "product_description"` en ella. Una respuesta `>= 400` lo **libera**: un fallo nunca cuesta créditos. Lo que decide es **el trabajo, no la conexión**: el cobro se hace cuando tu ruta responde, aunque el cliente ya haya cerrado la página. Sin créditos suficientes la respuesta es `402` y el trabajo nunca corre:

```json
{ "status": 402, "data": { "reason": "insufficient_credits", "action": "product_description", "credits": 5, "available": 3 } }
```

| Qué pasa | Los créditos (la acción cuesta 5 y la billetera tiene 8) |
|---|---|
| El texto se escribe y la respuesta llega | 5 cobrados, quedan 3 |
| El texto se escribe, y el cliente cerró la página un segundo antes | 5 cobrados, quedan 3: el trabajo se hizo |
| El trabajo falla (`500`), con la página abierta o cerrada | 0 cobrados, quedan 8 |
| El servidor se detiene a mitad y nadie responde | los 5 esperan reservados, y el job los devuelve después de `CREDITS.RESERVATION_MINUTES` |

`credits` es lo que cuesta y `available` lo que tiene la billetera, así la pantalla dice «Cuesta 5 créditos y tienes 3» sin otro pedido.

**La plataforma pone el precio.** El arranque escribe cada acción declarada una vez en `credit_action_prices` y nunca la pisa. La plataforma lee y edita precios con `GET /credit_action_price/get_all`, `GET /credit_action_price/get?id=` y `PUT /credit_action_price/edit?id=` `{ credits?, name?, description?, translations?, is_active? }` (permiso `credit_action_price.*`, alcance `platform`, auditado `credit_action_price.updated`); el siguiente pedido ya usa el precio nuevo. Una acción apagada (`is_active: false`) o con precio `0` es **gratis**: no se cobra nada por ella. Si llama a la IA con `free: coveredByAction(res)`, entonces se cobran sus tokens; para regalarla y pagar tú el modelo, escribe `free: true`. No hay agregar ni borrar: el código declara las acciones. Los mismos precios, y los paquetes, se pueden escribir en un archivo con los planes ([Cobros 3.14](billing.md#314-los-planes-en-un-archivo-plans-apply-y-plans-export)). Un código que nunca se declaró responde `500` (falla cerrado, nunca regala la acción). Las pantallas leen cuánto cuesta cada acción con `GET /me/credits/prices` (`[{ code, name, description, credits }]`, solo acciones activas, en el idioma de la persona) para mostrar «Escribirla (5 créditos)» antes del clic; el contrato marca una ruta que cobra con `x-credit-action` y su `402`.

**¿Cuál elijo?**

| Quieres | Usa | Ejemplo | Respuesta cuando no se puede |
|---|---|---|---|
| Un número de usos **por periodo, incluido en el plan** («100 exportaciones al mes en Pro») | `--plan-limit` en el generador para las filas de una tabla, `requireQuota(metric, n)` para una ruta ([billing](billing.md)) | las tareas de Zapier, los builds de Vercel | `402` (existe un plan mejor) o `429`, `reason: "quota_exceeded"` |
| Un **precio en créditos por uso**, pagado de la billetera (créditos del plan o paquetes) | `spendCredits(code)` | Clay, Apollo, Midjourney | `402`, `reason: "insufficient_credits"`, con `action`, `credits` y `available` |
| Solo **comprobar** que hay `n` créditos antes de un trabajo que cobra por su cuenta (una llamada de IA cobra sus tokens) | `requireCredits(n)` | una ruta larga de IA | `402`, `reason: "insufficient_credits"` |

Se combinan: una ruta puede tener una cuota del plan **y** un precio en créditos. Nunca pongas `spendCredits` en una ruta cuyas llamadas de IA ya cobran sus tokens, o el cliente paga dos veces: elige uno, un precio fijo (`spendCredits`, y `free: coveredByAction(res)` en las llamadas) o los tokens (`requireCredits`, y las llamadas como están).

| ¿Cuál elijo para un botón de IA? | Elige | Ejemplo |
|---|---|---|
| El trabajo es siempre más o menos del mismo tamaño | Un precio fijo: el cliente lo sabe antes del clic | «Escribir la descripción de un producto»: 5 créditos |
| Puede ser diez veces más grande para una persona que para otra | Los tokens, con `requireCredits(n)` para frenar a quien casi no tiene | «Resumir este documento»: 2 páginas o 200 |

`GET /ai/margins` revisa los modelos, los planes, los paquetes y la búsqueda en la web, no el precio de tus propias acciones. Revísalo tú: un crédito que vale US$ 0,001 y una acción de 5 traen US$ 0,005, así que su modelo tiene que costarte menos que eso cada vez.

**Configuración** (ver [CONFIGURATION](../CONFIGURATION.md)):

| Llave | Por defecto | Significado |
|---|---|---|
| `MODULES.credits` | `false` | Activa el módulo. Apagado: la IA funciona sin créditos; las rutas responden 404 `CREDITS_DISABLED`; los datos se quedan. |
| `CREDITS.ROLLOVER` | `false` | `true`: los créditos de un periodo se acumulan en lugar de vencer (todos, en todos los planes; un plan puede guardar una parte con `credits_rollover`). |
| `CREDITS.PACK_EXPIRY_MONTHS` | `12` | Los meses que dura un paquete después de su pago; `0` = nunca. |
| `CREDITS.TRIAL_AI_BUDGET_USD` | `0` | Los dólares estadounidenses de IA de pago que puede costar una prueba gratis. |
| `CREDITS.AUTO_TOP_UP` | `{ ENABLED: true, MAX_PER_MONTH: 10 }` | Si los clientes pueden elegir la recarga automática, y el máximo de compras al mes que pueden elegir. |
| `CREDITS.OVERAGE` | `{ ENABLED: false }` | Si los clientes de planes con `credits_overage` pueden usar créditos y pagarlos después. |
| `CREDITS.RESERVATION_MINUTES` | `15` | Cuánto vive una retención sin terminar antes de que el job la libere. |
| `CREDITS.EXPIRING_SOON_DAYS` | `7` | La ventana de `expiring_soon`. |
| `CREDITS.EXPIRY_NOTICE_DAYS` | `30` | Días antes de que venzan los créditos **comprados** en que se le avisa a su dueño (el aviso `CREDITS_EXPIRING`, evento `credits.expiring`), una vez por paquete. De un paquete que dura poco se avisa en el último tercio de su vida, nunca el día en que se compra. `0` = nunca. |
| `CREDITS.LOW_NOTICE_PERCENT` | `80` | El porcentaje de los créditos que tiene que estar usado para el aviso `CREDITS_LOW` (evento `credits.low`) y para `low` en `GET /me/credits`; `0` = nunca. |
| `TENANCY.SUB_ACCOUNT_CREDITS` | `"shared"` | Quién paga los créditos que usa el cliente de una agencia: `shared`, la agencia; `own`, cada cliente. |
| `AI.CREDITS.PAUSE_AT_PERCENT` | `90` | Las ejecuciones de agente se pausan antes de pasar este porcentaje. |

**Nunca a pérdida.** Con el módulo encendido, una llamada de IA nunca le cuesta a la plataforma más de lo que cobra. Cinco reglas que revisa el servidor:

1. **Un precio por modelo, con su día.** Cada modelo de pago (todo proveedor que no sea local: Ollama, LM Studio, vLLM, un servidor compatible con OpenAI y el falso son locales y cuestan 0) necesita `AI.PRICES.<model>` con `INPUT_PER_MILLION`, `OUTPUT_PER_MILLION`, opcionalmente `CACHED_INPUT_PER_MILLION`, y `SINCE` (el día en que lo revisaste). Sin eso el arranque se detiene (`config check`). Un precio con más de `AI.MARGIN.PRICE_REVIEW_DAYS` días queda marcado para revisar.
2. **Una tarifa guarda el margen mínimo.** Un crédito vale lo que deja el crédito más barato que se vende: el paquete activo más barato, o el plan pagado que da más créditos por dólar (otras monedas pasan por `AI.MARGIN.USD_RATES`). El margen de un modelo es `1 - costo / cobrado` para su entrada, su salida y su entrada en caché; cuenta el menor. Una tarifa (`/ai_credit_rate/add` o `edit`) que deja un modelo bajo `AI.MARGIN.MIN_PERCENT` responde `400` y dice la tarifa mínima que lo guarda. Borrar una tarifa que dejaría un modelo con otra más barata también responde `400`.
3. **La reserva es el peor caso.** Antes de una llamada, la entrada se cuenta como sus bytes UTF-8 (un token nunca es menos de un byte) más 16 tokens por mensaje y 64 por llamada, y la salida como `max_tokens`. El cobro después de la llamada nunca se recorta a favor del cliente.
4. **Un plan nunca regala IA.** Los créditos de un plan, gastados en el modelo más caro que no está bloqueado, cuestan como mucho `AI.MARGIN.PLAN_MAX_PERCENT` del precio de un mes de él. Un año da sus créditos doce veces, así que su precio cuenta dividido entre doce: un año de 190.00 tiene 15.83 para los créditos de cada mes. Un precio de un mes o menos cuenta completo. Un plan gratis, o uno de pago único (de por vida), solo da créditos cuando todos los modelos cuestan 0. Un plan, un precio o un paquete que lo rompe responde `400`, y también `plans apply` (no escribe nada). Para un plan y sus precios la respuesta dice `data.reason: "ai_at_a_loss"`, así el editor lo cuenta con sus propias palabras, y `info` trae las cifras. Ejemplo: un plan cuyos créditos te cuestan como mucho US$ 10 al mes.

| Precio | Queda para cada mes | La IA se lleva | Con el límite del 35 % |
|---|---|---|---|
| 29.00 al mes | 29.00 | 34 % | Se guarda |
| 348.00 al año | 29.00 | 34 % | Se guarda |
| 290.00 al año («dos meses gratis») | 24.16 | 41 % | Se rechaza: `400`, `ai_at_a_loss` |
| 174.00 por 6 meses | 29.00 | 34 % | Se guarda |

   Para dar aquí dos meses gratis, baja los créditos del plan, o su modelo avanzado, o sube `PLAN_MAX_PERCENT` sabiendo lo que pierdes.
5. **Sin deudas.** Un modelo sin precio, sin valor para el crédito o bajo el margen queda **bloqueado**: sus llamadas responden `503` `model_blocked`, no se reserva nada, el error va al log y los super admins reciben un aviso (`AI_MODEL_BLOCKED`, una vez por proceso). Se vuelve a usar en cuanto se arregla su tarifa o su precio.

**Un tope para un trabajo.** Un trabajo que nadie mira necesita su propio límite. `withCreditScope({ cap, used: 0, refused: false }, work)` (`tenshi/credits/CreditScope.ts`) cuenta cada cobro que se hace dentro de `work`, llame a lo que llame: el modelo, la revisión de las reglas, una búsqueda en la web. La llamada que pasaría el tope se rechaza antes de enviarse (`RunCapPauseError`). Lo usan los [programados](schedules.md). Fuera de una petición, una acción que cuesta créditos se cobra con `spendCreditsFor(userId, code, work)`.

`GET /ai/margins` (solo el super admin) lo muestra todo: `credit_value_usd` y la `cheapest_source`, cada modelo con su `price`, `price_stale`, `rate`, `margin_percent`, `min_rate` y `status`, y cada plan con su `price_usd` (en un precio más largo que un mes, lo que queda para cada mes), `max_ai_cost_usd`, `percent` y `ok`.

**¿Cuál elijo? (los márgenes)**

| Vendes | Configura | Ejemplo |
|---|---|---|
| Solo modelos locales (Ollama) | Nada: cuestan 0, toda tarifa es margen | un asistente interno |
| Modelos de pago, créditos en paquetes | `AI.PRICES` de cada modelo, y luego las tarifas que sugiere `GET /ai/margins` (`min_rate`) | US$ 10 por 10 000 créditos: un crédito vale US$ 0,001 |
| Modelos de pago, créditos en el plan | Lo mismo, y planes cuyos créditos quedan bajo el 35 % del precio | Pro a US$ 29 con 14 000 créditos cuando un crédito cuesta como mucho US$ 0,0007 |
| Un plan gratis con IA | Nada: los créditos que da un plan gratis son solo para los modelos que cuestan 0 ([niveles de IA](ai-and-agents.md)) | 5 000 créditos gratis de Ollama |

Subir `MIN_PERCENT` protege más contra un proveedor que sube el precio; 30 % es el piso usual de los SaaS de IA (estándar de la industria). Los precios en otras monedas necesitan su tipo de cambio en `AI.MARGIN.USD_RATES` (`{ "CRC": 0.002 }`); si no, el valor del crédito es desconocido y los modelos de pago quedan bloqueados.

**Multi-tenant.** La billetera, el ledger, las reservas y los lotes son entidades del tenant: en modo multi, `/me/credits` es la billetera de la **organización activa**, y una llamada fuera de toda organización falla cerrado («fail closed», 403). Cuando un proyecto pasa entre `single` y `multi`, `npm run tenancy:to-multi` y `tenancy:to-single` mueven la billetera con su libro, reservas y lotes entre el usuario y la organización de la que es dueño (con `to-multi --strategy=per-user` cada cliente es dueño de una organización propia, así que los registros de cada cliente van a la suya) (nunca mezclan dos billeteras; los casos ambiguos se listan, ver la [guía multi-tenant](multi-tenant.md)).

## 4. Por qué se hizo así

**Decisión: un ledger de solo inserción.** Cada movimiento es una fila nueva; nada se actualiza ni se borra. Los números de la billetera siempre se pueden explicar sumando las filas. Ver [ADR 0006](../adr/0006-append-only-credit-ledger.md).

- *Descartado:* una sola columna `balance` que se actualiza. Es más simple, pero cuando un cliente pregunta «¿por qué tengo 12 créditos?» no hay respuesta, y un error no deja rastro.
- *Costo:* tres filas por llamada de IA (reserve, release, consume) y una tabla aparte `credit_lots`, porque los lotes cambian y el ledger no puede.

**Decisión: 402 para «sin créditos».** El cliente lo puede resolver comprando o esperando, así que 402 Payment Required es el estado honesto. El 409 queda para conflictos de estado (una idempotency key reutilizada, ajustar por debajo de cero). Ver [ADR 0007](../adr/0007-402-insufficient-credits.md).

**Decisión: reservar primero, cobrar después.** No conocemos el costo real hasta que el modelo responde, pero no debemos llamarlo cuando el usuario no puede pagar. Entonces retenemos una estimación y luego liquidamos el valor real. *Descartado:* cobrar solo después de la llamada, lo que deja que un usuario con 0 créditos genere deuda, y cobrar la estimación, que cobra de más.

**Decisión: los créditos de un paquete se agregan dentro de la transacción del pago** (no en un handler del evento `payment.succeeded`). El pago y sus créditos cambian juntos o no cambian; no hay ventana entre el commit y el evento. El registro `registerPaymentPurpose` es genérico, así que tu propia app puede agregar sus propios propósitos.

**Decisión: el rollover viene apagado, y cada plan puede guardar una parte.** `CREDITS.ROLLOVER` es una sola regla para todos los planes, fácil de explicar; un plan que quiere más lo dice con `credits_rollover`, los créditos que como mucho pasan al periodo siguiente. *Descartado:* créditos que nunca vencen para todos, porque lo que la gente guarda durante meses es una deuda de la plataforma.

## 5. Qué protege

- **Doble gasto (concurrencia).** La billetera se bloquea con `FOR UPDATE` en cada movimiento, y luego la reserva o el lote, siempre en ese orden (sin «deadlocks», bloqueos mutuos). 10 reservas simultáneas con créditos para 3 dan exactamente 3.
- **Doble cobro.** El ledger tiene una **llave de idempotencia única** por fila: `period:<id>`, `payment:<id>`, `refund:<id>`, `reserve:<id>`, `consume:<id>`, o el `Idempotency-Key` propio del admin. Un webhook repetido, un reintento o un clic doble no pueden sumar ni cobrar dos veces. La misma llave con una petición distinta responde 422.
- **Saldo negativo.** El consumo, el vencimiento, los reembolsos y los ajustes negativos se limitan a lo disponible (un ajuste negativo por encima de eso responde 409).
- **Manipulación.** No hay `UPDATE` ni `DELETE` del ledger en el código ni una ruta PUT/PATCH/DELETE sobre él (una prueba unitaria lo busca).
- **Filtraciones entre clientes.** Dos dueños nunca comparten créditos; en modo multi-tenant la billetera es de la organización y el filtro falla cerrado ([ADR 0018](../adr/0018-tenant-filter-fails-closed.md)).
- **Filtraciones dentro de una agencia.** A un cliente se le responde solo lo que usó: nunca cuántos créditos tiene su agencia, qué compró, ni qué usó otro cliente.
- **Privacidad.** La exportación tiene una sección `credits` y borrar una cuenta anonimiza la billetera; las filas del ledger no se reescriben.
- **Vender a pérdida.** Una tarifa, un paquete o un plan que deja un modelo bajo el margen mínimo no se guarda, y un modelo que cae bajo él se bloquea (`503 model_blocked`) en vez de endeudarse.

Errores comunes que evita: cobrar dos veces una llamada de IA después de un reintento, perder un crédito cuando el proceso muere a mitad de la llamada (la retención vence), y entregar un paquete dos veces porque tres cosas confirman un pago.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/Credits.test.ts` | `describe('The arithmetic of the credits')`: redondeo hacia arriba y tarifas en caché. `describe('The ledger is insert only')`: ningún SQL ni ruta edita el ledger. `describe('AIClient holds, settles and releases ...')`: el orden reservar, llamar, liquidar. |
| `test/integration/Credits.test.ts` | `10 reservations at the same moment with credits for 3 give exactly 3`; `the same period twice gives its credits once`; `a refund of a pack takes back its share`; `two owners never share credits`. |
| `test/e2e/Credits.e2e.test.ts` | `without credits the AI answers 402 and the model is never called`; `a pack confirmed by the answer, a webhook and the reconciliation gives its credits once`; `with MODULES.credits false the AI works as before`. |
| `test/unit/AIMargins.test.ts` y `test/e2e/AIMargins.e2e.test.ts` | `the value of a credit`, `the smallest rate that keeps 30 %`, `a plan never gives more AI than it pays`; de punta a punta, `a rate below the minimum margin is not saved`, `a pack that makes credits too cheap is not saved`, `a paid model without price is blocked and the super admins are told once`. |
| `test/e2e/CreditsMulti.e2e.test.ts` | `A member of A spends the credits of A; B never sees nor spends them`. |
| `test/e2e/CreditsAgency.e2e.test.ts` | Dos clientes gastando a la vez, un cliente de otra agencia, uno que paga lo suyo, lo que vuelve, y lo que un cliente no puede ver ni comprar. |
| `test/integration/FreePlanCredits.test.ts` | Una vez al mes con dos servidores, nada se acumula, y ninguno en un mes en que un plan de pago ya dio créditos. |
| `test/e2e/CreditPackQuote.e2e.test.ts` | La cotización de un paquete y su pago con el mismo número: sin cupón, uno del 50 %, uno limitado a planes, uno que cubre todo, yenes. |
| `test/integration/CreditActions.test.ts` | El precio de una acción: la siembra nunca pisa un precio; reservar y luego cobrar con la acción en el ledger; liberado con un `500`; cobrado cuando el trabajo se hizo y la página se cerró, y guardado para el job cuando nadie responde; apagada o en `0` es gratis; dos pedidos a la vez con créditos para uno: pasa exactamente uno; un código no declarado falla cerrado. |
| `test/e2e/CreditActions.e2e.test.ts` | `GET /me/credits/prices`, el `402` con `action`, `credits` y `available`, el cobro en el historial, y la plataforma editando un precio que el siguiente pedido ya usa. |

## 7. Para entrevistas

**P:** ¿Por qué un ledger de solo inserción en lugar de actualizar un saldo?
**R:** Porque es auditable y seguro: cada movimiento es una fila con una razón y una referencia, así que cualquier saldo se puede explicar y nada se sobrescribe. En Tenshi la fila de la billetera es una caché de la suma del ledger, y las pruebas de integración comprueban que las dos coinciden después de cada paso.

**P:** ¿Cómo evitas que dos peticiones gasten los mismos créditos?
**R:** Cada movimiento corre en una transacción que bloquea la fila de la billetera con `SELECT ... FOR UPDATE`, así que los movimientos de una billetera se serializan. La prueba lanza 10 reservas a la vez con créditos para 3 y exactamente 3 tienen éxito.

**P:** ¿Por qué reservar antes de la llamada de IA y ajustar después?
**R:** El costo real se conoce solo después de la respuesta, pero la decisión de llamar se toma antes. Retener una estimación protege al negocio; liquidar el uso real es justo con el cliente. Si el proceso muere, la retención vence y un job la libera.

**P:** ¿Qué estado HTTP devuelves cuando no hay créditos, y por qué?
**R:** 402 Payment Required, porque el cliente lo puede arreglar pagando. Un 409 significaría un conflicto de estado, que no es el caso.

**P:** ¿Cómo evitas entregar el mismo paquete dos veces cuando el pago lo confirman la respuesta, un webhook y un job de conciliación?
**R:** Los créditos se escriben dentro de la transacción que marca el pago como exitoso, y la llave del ledger `payment:<id>` es única. Quien llega segundo encuentra la llave y no hace nada.

## 8. Pruébalo tú

Corre las pruebas que demuestran el 402 y los ajustes idempotentes (necesitan la base de datos de pruebas, ver [TESTING](../TESTING.md)):

```bash
npx jest test/e2e/Credits.e2e.test.ts --runInBand
```

Observa que `without credits the AI answers 402 and the model is never called` pasa, luego abre la prueba y busca la línea `expect(fake.requests.length).toBe(calls)`: el modelo no fue llamado. Después, en tu propia copia, activa el módulo (`MODULES.credits = true`), llama a `GET /me/credits` y agrega créditos con la ruta `adjust` dos veces usando el **mismo** `Idempotency-Key`: el saldo cambia una sola vez.

---
**Anterior:** [Pagos y conciliación](payments.md) · **Siguiente:** [Caché](cache.md) · **Índice:** [Índice de la documentación](../README.md)
