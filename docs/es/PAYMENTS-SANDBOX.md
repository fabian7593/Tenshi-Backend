# Probar los proveedores de pago contra su sandbox

> English: [PAYMENTS-SANDBOX.md](../en/PAYMENTS-SANDBOX.md)

> **Nivel:** avanzado  ·  **Para:** quien conecta Stripe, PayPal o Tilopay a un proyecto Tenshi por primera vez.

Las pruebas unitarias de los proveedores usan dobles de `fetch`: demuestran que Tenshi manda lo que dice la documentación, no que el proveedor lo acepte. Esta guía corre el **ambiente de prueba real** de un proveedor, paso a paso. Está **apagada por defecto**: `npm test` nunca la corre y nunca usa una llave real.

## 1. Qué comprueba

Para el proveedor que elijas (`stripe`, `paypal` o `tilopay`), en este orden:

1. **Un pago.** Stripe: un token de tarjeta de prueba, sin paso humano. PayPal y Tilopay: la prueba imprime una URL, **tú** la abres y pagas con una cuenta o una tarjeta de prueba, y la prueba espera.
2. **El webhook real.** Un servidor pequeño escucha en tu computador; el proveedor lo llama por un túnel; la prueba comprueba que la firma (o la lectura por API) se acepta.
3. **La marca y los 4 últimos dígitos** de la tarjeta (o la billetera de PayPal, sin dígitos).
4. **Un reembolso parcial** de la mitad del monto.
5. **Pausa y reanudación** de una suscripción que el proveedor renueva (Stripe y PayPal; Tilopay no tiene, Tenshi la cobra).
6. **Un cambio de plan** (Stripe: el ítem de la suscripción cambia a un segundo precio del mismo intervalo, sin cobrar nada ahora; PayPal: la suscripción se termina, y terminar una que el paso 5 ya terminó sigue siendo un éxito; Tilopay: un cobro de la tarjeta guardada).

Un paso que necesita un valor que no diste (un precio de Stripe, un plan de PayPal) lo dice y se salta. Nunca se simula.

## 2. El comando

```bash
npm run test:sandbox -- --provider=stripe
```

- **En PowerShell de Windows**, escribe el doble guion entre comillas, o usa la variable:

```powershell
npm run test:sandbox '--' --provider=stripe
$env:TENSHI_SANDBOX_PROVIDER = "stripe"; npm run test:sandbox
```

- **Las llaves** nunca van en el comando. Ponlas en un archivo **fuera del repositorio** (líneas `LLAVE=VALOR`) y apúntalo:

```powershell
$env:TENSHI_SANDBOX_ENV_FILE = "$HOME\secretos\tenshi-sandbox.env"
```

El archivo lleva las variables de siempre `TENSHI_PAYMENTS_<NOMBRE>_<LLAVE>` y las opcionales `TENSHI_SANDBOX_*` de la tabla siguiente. Una variable que ya esté en el entorno gana sobre el archivo. El comando comprueba que las llaves existan (imprime solo sus nombres) y nunca se imprime ningún valor.

| Variable | Por defecto | Para qué |
|----------|-------------|----------|
| `TENSHI_SANDBOX_PROVIDER` | ninguno | `stripe`, `paypal` o `tilopay` (en vez del flag) |
| `TENSHI_SANDBOX_ENV_FILE` | ninguno (obligatoria) | El archivo con las llaves |
| `TENSHI_SANDBOX_PORT` | `3920` | El puerto del servidor local que recibe los webhooks y el regreso de las páginas |
| `TENSHI_SANDBOX_WAIT_SECONDS` | `300` | Cuánto espera un paso que necesita a una persona |
| `TENSHI_SANDBOX_CURRENCY`, `TENSHI_SANDBOX_AMOUNT` | `USD`, `1000` | El pago de prueba (unidades menores) |
| `TENSHI_SANDBOX_EMAIL` | `sandbox@example.com` | El cliente de la prueba |
| `TENSHI_SANDBOX_STRIPE_PAYMENT_METHOD` | `pm_card_visa` | El método de pago de prueba de Stripe |
| `TENSHI_SANDBOX_STRIPE_PRICE_ID`, `TENSHI_SANDBOX_STRIPE_PRICE_ID_2` | ninguno | Dos precios de prueba **mensuales** (`price_...`): el primero para el paso 5, el segundo para el paso 6 |
| `TENSHI_SANDBOX_PAYPAL_PLAN_ID` | ninguno | Un plan de prueba (`P-...`) para los pasos 5 y 6 |

## 3. Un túnel gratis para los webhooks

Los proveedores llaman a una dirección pública; tu computador no tiene una. Un túnel se la da. Para la prueba, apunta el túnel al puerto del servidor del sandbox (`3920`), no a la app.

- **Cloudflare Tunnel** (`cloudflared tunnel --url http://localhost:3920`) es gratis, **no pide cuenta** para un túnel rápido e imprime una dirección como `https://algo.trycloudflare.com`. Es la que usa esta guía.
- **ngrok** es la más conocida (`ngrok http 3920`); su plan gratis pide una cuenta. Las dos sirven y son comunes en la industria.

Usa la dirección impresa (con cualquier ruta) como URL del webhook en el proveedor. En un proyecto real la URL es `POST /payments/webhooks/<proveedor>` de tu servidor.

## 4. Dónde está cada llave de prueba

Las páginas de los paneles cambian; si un nombre de abajo no coincide, busca la misma palabra. Toma capturas de tu propio panel para tu equipo: las llaves nunca van al repositorio.

### Stripe ([panel](https://dashboard.stripe.com/test/apikeys))

1. Activa el **modo de prueba** (o usa una cuenta sandbox) y abre **Developers → API keys**.
2. Copia la **Publishable key** (`pk_test_...`) y la **Secret key** (`sk_test_...`): `TENSHI_PAYMENTS_STRIPE_PUBLISHABLE_KEY` y `TENSHI_PAYMENTS_STRIPE_SECRET_KEY`.
3. **Developers → Webhooks → Add endpoint**: la dirección del túnel y los eventos de pagos, reembolsos y suscripciones. Copia su **Signing secret** (`whsec_...`) a `TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET`. Pon en el endpoint la misma versión de API que `PAYMENTS.PROVIDERS.STRIPE.API_VERSION`.
4. (Pasos 5 y 6) **Product catalog**: crea un producto con dos precios de prueba **recurrentes mensuales** (cada uno con otro monto) y copia sus `price_...` a `TENSHI_SANDBOX_STRIPE_PRICE_ID` y `..._PRICE_ID_2`.

*Alternativa estándar:* la CLI de Stripe (`stripe listen --forward-to localhost:3920`) no necesita túnel e imprime su propio `whsec_...`; usa ese valor como secreto del webhook.

### PayPal ([panel de desarrolladores](https://developer.paypal.com/dashboard/))

1. **Apps & Credentials**, cambia a **Sandbox**, **Create App**. Copia el **Client ID** y el **Secret**: `TENSHI_PAYMENTS_PAYPAL_CLIENT_ID` y `TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET`.
2. En la app, **Add Webhook**: la dirección del túnel y los eventos `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.REFUNDED`, `BILLING.SUBSCRIPTION.ACTIVATED`, `BILLING.SUBSCRIPTION.CANCELLED`, `BILLING.SUBSCRIPTION.PAYMENT.FAILED` y `PAYMENT.SALE.COMPLETED`. Su **Webhook ID** es `TENSHI_PAYMENTS_PAYPAL_WEBHOOK_ID`.
3. **Testing tools → Sandbox accounts**: usa la cuenta de prueba *personal* para aprobar los pagos.
4. (Pasos 5 y 6) Crea un **plan** (API de Subscriptions; el plan de una prueba gratis necesita un ciclo de prueba tan largo como `trial_days` del precio) y pon su id en `TENSHI_SANDBOX_PAYPAL_PLAN_ID`. Tu proyecto necesita `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL = "automatic"` para que se usen sus planes.

### Tilopay

1. En el panel de Tilopay abre las **credenciales de API** de tu integración (las páginas no son públicas: si un nombre difiere, pregunta a tu contacto de Tilopay). Necesitas el **usuario de API**, la **contraseña de API** y la **llave de API**: `TENSHI_PAYMENTS_TILOPAY_API_USER`, `..._API_PASSWORD`, `..._API_KEY`.
2. Pide a Tilopay **tarjetas de prueba** y un comercio sandbox. La prueba imprime la URL de la página que guarda la tarjeta; cuando pagas, la página te manda a `http://127.0.0.1:3920/return?...` y la prueba sigue con lo que volvió.
3. El webhook de Tilopay es solo una pista (el pago se vuelve a leer con su API), así que la prueba acepta cualquier llamada mientras la lectura funcione.

## 5. Después de la corrida

Anota en qué se diferenció de la documentación. Estos puntos salen de la documentación de cada proveedor y **todavía no se confirmaron con una cuenta de prueba real**. Míralos en tu corrida, antes de cobrarle a un cliente:

- PayPal: que `subscriber.payment_source.paypal.experience_context` se acepte en una suscripción (reemplaza al obsoleto `application_context`), y que una suscripción suspendida responda `204`.
- Stripe: que una suscripción pausada y reanudada con `trial_end` cobre en esa fecha y no antes, y que el ítem con precio nuevo y `proration_behavior=none` no genere ninguna factura ahora (la próxima trae el precio nuevo).
- Stripe y PayPal: la respuesta exacta cuando se cancela otra vez una suscripción que ya terminó (Tenshi lee la suscripción después de cualquier rechazo, así que el código no depende de ella).
- Tilopay: si un token se puede (o no) comprobar sin cobrarlo, el algoritmo de `OrderHash` y qué significa un HTTP `300` (las preguntas están listadas en `TilopayProvider.ts`).

Fuentes de las llamadas a los proveedores, todas leídas el 2026-12-07: las páginas de Stripe [pausar el cobro](https://docs.stripe.com/billing/subscriptions/pause-payment) y [actualizar una suscripción](https://docs.stripe.com/api/subscriptions/update); la [API de Subscriptions](https://developer.paypal.com/docs/api/subscriptions/v1/) y la [API de Orders](https://developer.paypal.com/docs/api/orders/v2/) de PayPal; el [OpenAPI](https://tilopay.com/developers/openapi.json) de Tilopay.
