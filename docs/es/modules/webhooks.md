# Webhooks

> **Módulos cubiertos:** `webhooks`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 12 min
> English: [original](../../en/modules/webhooks.md)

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

Un «webhook» es una llamada HTTP que **tu servidor le hace al servidor de otra persona** cuando algo ocurre («un pago tuvo éxito»). El módulo `webhooks` deja que cada usuario registre una URL y elija eventos. Cuando ocurre el evento, Tenshi envía un `POST` **firmado** a esa URL, a través de la [cola](queue-and-jobs.md), así que se reintenta si el receptor está caído.

Estos son «webhooks» **salientes** (Tenshi te llama a ti). Los «webhooks» que los proveedores de pago envían *a* Tenshi son otra cosa y se explican en [Pagos](payments.md).

## 2. Un ejemplo pequeño y completo

**1. Registrar un endpoint.** La URL debe ser pública; aquí el receptor corre en la misma máquina, lo cual se permite solo porque `WEBHOOKS.ALLOWED_HOSTS` la lista (mira la sección 3).

```bash
curl -X POST http://localhost:3000/webhooks/endpoints \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "url": "http://127.0.0.1:62365/hooks/tenshi", "events": ["payment.succeeded", "payment.refunded"], "description": "my CRM" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 457,
    "user_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
    "url": "http://127.0.0.1:62365/hooks/tenshi",
    "description": "my CRM",
    "events": ["payment.succeeded", "payment.refunded"],
    "is_active": true,
    "created_date": "2026-11-30T00:12:33.000Z",
    "updated_date": "2026-11-30T00:12:33.000Z",
    "secret": "<whsec_...>"
  },
  "info": "Webhook endpoint created. Keep the secret now: it is shown only once"
}
```

| Campo | Significado |
|---|---|
| `events` | Lo que quiere el endpoint. `["*"]` significa todos. Nombres permitidos: `GET /webhooks/events` (las claves de `WEBHOOKS.EVENTS`: `payment.succeeded`, `payment.failed`, `payment.refunded`, `subscription.activated`, `subscription.renewed`, `subscription.past_due`, `subscription.canceled`, `subscription.expired`). |
| `is_active` | Apágalo con `PUT /webhooks/endpoints/:id { "is_active": false }`; las entregas pendientes se cancelan. |
| `secret` | `whsec_` más 256 bits aleatorios. **Se muestra una sola vez** (al crear y al rotar). Tenshi lo guarda cifrado; un `GET` posterior no lo devuelve. |

Una dirección privada se rechaza cuando la guardas (protección contra SSRF):

```json
{
  "status": { "id": 6, "message": "Validations Error", "http_code": 400 },
  "data": null,
  "info": "The webhook URL points to a private or local address (10.0.0.5): use a public address, or add the host to WEBHOOKS.ALLOWED_HOSTS if you trust it"
}
```

**2. Enviar un evento de prueba** (un «ping»). Pasa por la cola como un evento real.

```bash
curl -X POST http://localhost:3000/webhooks/endpoints/457/ping \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 685,
    "endpoint_id": 457,
    "event": "webhook.ping",
    "event_id": "evt_h5eVgRe7UHkqaJFOgPQ6eHAK",
    "status": "pending",
    "attempts": 0,
    "response_code": null,
    "duration_ms": null,
    "response_body": null,
    "last_error": null,
    "payload": {
      "id": "evt_h5eVgRe7UHkqaJFOgPQ6eHAK",
      "type": "webhook.ping",
      "created_at": "2026-11-30T00:12:33.394Z",
      "data": { "endpointId": 457, "message": "This is a test delivery of Tenshi" }
    },
    "created_date": "2026-11-30T00:12:33.000Z",
    "delivered_at": null
  },
  "info": "Test delivery queued: see its result in the deliveries of the endpoint"
}
```

**3. Lo que recibe el receptor.** Esto es lo que llegó al receptor de prueba, tal como se capturó:

```
POST /hooks/tenshi
Content-Type: application/json
User-Agent: Tenshi-Webhooks/2.0
Tenshi-Signature: t=1795997553,v1=49892609e68ddf9d75f360b18c9292e56fa6814a4f31d2166644a886e0dd6272
Tenshi-Event: webhook.ping
Tenshi-Delivery: 685
Tenshi-Event-Id: evt_h5eVgRe7UHkqaJFOgPQ6eHAK

{"id":"evt_h5eVgRe7UHkqaJFOgPQ6eHAK","type":"webhook.ping","created_at":"2026-11-30T00:12:33.394Z","data":{"endpointId":457,"message":"This is a test delivery of Tenshi"}}
```

| Parte | Significado |
|---|---|
| Cuerpo `id` / `type` / `created_at` / `data` | El **sobre** (envelope): igual para todos los endpoints de un mismo evento. `data` es el cuerpo (payload) del evento sin el contexto del servidor (la IP y el id de la petición nunca salen del servidor). |
| `Tenshi-Signature` | `t=<segundos unix>,v1=<HMAC-SHA256 en hexadecimal>` sobre `"<t>.<cuerpo crudo>"` con el secreto del endpoint. |
| `Tenshi-Event-Id` | Igual para las repeticiones de un mismo evento: úsalo para saltarte los duplicados. |
| `Tenshi-Delivery` | El id de la fila de esta entrega (mira el registro más abajo). |

**4. Verificar la firma en el receptor.** Usa el cuerpo **crudo**, no un JSON que se volvió a serializar:

```ts
import express from "express";
import { verifyWebhookSignature } from "./tenshi/webhooks/WebhookSignature"; // o vuelve a implementarla (abajo)

app.post("/hooks/tenshi", express.raw({ type: "application/json" }), (req, res) => {
    if (!verifyWebhookSignature(req.body, req.header("Tenshi-Signature"), process.env.TENSHI_WEBHOOK_SECRET!)) {
        return res.status(400).send("bad signature");
    }
    const event = JSON.parse(req.body.toString("utf8"));  // { id, type, created_at, data }
    // responde 2xx rápido; el mismo event.id puede llegar dos veces
    res.sendStatus(204);
});
```

En cualquier otro lenguaje la verificación es: separa el encabezado en `t` y `v1`; calcula `HMAC-SHA256(secret, t + "." + rawBody)` en hexadecimal; compáralo con `v1` en **tiempo constante**; rechaza si `t` tiene más de 5 minutos. En la captura, el secreto correcto verifica y un secreto equivocado (`whsec_wrong`) no.

**5. Ver el registro de entregas** con `GET /webhooks/endpoints/457/deliveries`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    {
      "id": 685, "endpoint_id": 457, "event": "webhook.ping", "event_id": "evt_h5eVgRe7UHkqaJFOgPQ6eHAK",
      "status": "succeeded",
      "attempts": 1,
      "response_code": 200,
      "duration_ms": 4,
      "response_body": "ok",
      "last_error": null,
      "payload": { "id": "evt_h5eVgRe7UHkqaJFOgPQ6eHAK", "type": "webhook.ping", "created_at": "2026-11-30T00:12:33.394Z", "data": { "endpointId": 457, "message": "This is a test delivery of Tenshi" } },
      "created_date": "2026-11-30T00:12:33.000Z",
      "delivered_at": "2026-11-30T00:12:33.000Z"
    }
  ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
}
```

`status` es `pending`, `retrying`, `succeeded`, `failed` (se rindió) o `canceled`. `response_body` guarda solo los primeros `WEBHOOKS.MAX_RESPONSE_BYTES` de la respuesta.

**6. Rotar el secreto** si se filtró: `POST /webhooks/endpoints/457/rotate_secret` responde el mismo objeto del endpoint con un `secret` **nuevo** y el info `New signing secret: keep it now, it is shown only once (the old one stopped working)`. Una entrega fallida se puede enviar otra vez con `POST /webhooks/deliveries/:id/redeliver` (una entrega nueva con el mismo cuerpo y el mismo id de evento).

| Ruta | Qué hace |
|---|---|
| `GET /webhooks/events` | Los eventos a los que se puede suscribir. |
| `GET/POST /webhooks/endpoints` | Listar (los propios, o cualquiera con `?user_id=` para el administrador) / crear. |
| `GET/PUT/DELETE /webhooks/endpoints/:id` | Leer / cambiar (`url`, `events`, `description`, `is_active`) / borrar con su registro. |
| `POST /webhooks/endpoints/:id/rotate_secret`, `.../ping` | Nuevo secreto / entrega de prueba. |
| `GET /webhooks/endpoints/:id/deliveries` | El registro. |
| `POST /webhooks/deliveries/:id/redeliver` | Enviar otra vez. |

Todas usan el módulo de permisos `WEBHOOK` (`CREATE`, `UPDATE`, `DELETE`, `GET_BY_ID`, `GET_ALL`). Un usuario solo ve sus propios endpoints (el id de otro usuario responde 404); el administrador ve todos.

## 3. Cómo funciona por dentro

```mermaid
sequenceDiagram
    participant E as Event bus (payment.succeeded)
    participant D as WebhookDispatcher
    participant Q as Queue (job webhook.deliver)
    participant J as WebhookDeliveryJob
    participant R as Receiver
    E->>D: event + payload
    D->>D: which active endpoints want it? (owner only, admin gets all)
    D->>Q: row in webhook_deliveries + job
    Q->>J: run (retry with backoff on failure)
    J->>J: decrypt secret, check URL, sign body
    J->>R: POST (timeout, no redirects, SSRF-safe connect)
    R-->>J: 2xx = succeeded; anything else = fail
    J->>J: record attempt (status, code, duration)
```

1. **Suscribir.** El módulo suscribe el dispatcher a cada evento de `WEBHOOKS.EVENTS` (y otra vez cuando cambia la configuración, sin reiniciar).
2. **Despachar.** Por cada endpoint activo que escucha el evento: una fila en `webhook_deliveries` y un job de la cola `webhook.deliver` (nombre de cola `webhooks`, idempotency key `webhook-delivery:<id>`, `maxAttempts = WEBHOOKS.MAX_ATTEMPTS`).
3. **Quién recibe qué.** Un endpoint del administrador recibe todos los eventos; cualquier otro endpoint solo recibe los eventos sobre su propio dueño (`payload.userId`). Nadie recibe los pagos de otro usuario.
4. **Enviar.** `tenshi/webhooks/WebhookSender.ts` hace el POST del cuerpo con un timeout, **nunca sigue redirecciones** (un 3xx cuenta como fallo) y lee solo los primeros bytes de la respuesta.
5. **Reintentar.** Estado 2xx = `succeeded`. Cualquier otra cosa lanza un error, así que la cola reintenta con backoff exponencial. Después del último intento la entrega queda `failed` (y el job `dead`). Un endpoint borrado o apagado cancela sus entregas pendientes. Una URL rechazada por el guardia SSRF, o un secreto que no se puede descifrar, **no se reintenta** (`PermanentJobError`).

**Guardia SSRF** (`tenshi/webhooks/SsrfGuard.ts`). SSRF = falsificación de peticiones desde el servidor (server-side request forgery): el usuario elige la URL pero *nuestro servidor* hace la llamada, así que sin cuidado podría apuntarla a `http://169.254.169.254` (metadatos de la nube) o a `http://localhost:3306`. El guardia revisa la URL cuando se guarda **y otra vez al conectar** (`guardedLookup`): la IP que se revisó es la IP que se usa, así que un DNS rebinding no puede cambiarla. Rechaza rangos de loopback, privados, link-local, carrier-grade NAT, multicast y reservados, también IPv4 escondido dentro de IPv6, y en producción solo permite `https` y nada de `user:password@`.

**Configuración** (mira [CONFIGURATION](../CONFIGURATION.md)):

| Clave | Por defecto | Significado |
|---|---|---|
| `MODULES.webhooks` | `true` | Depende de `queue`. Apagado: las rutas responden 404. |
| `WEBHOOKS.EVENTS` | los 8 eventos de arriba | Eventos a los que se puede suscribir. |
| `WEBHOOKS.ENCRYPTION_KEY` | valor solo para desarrollo | Cifra los secretos de los endpoints. Defínela en producción con la variable de entorno `TENSHI_WEBHOOKS_ENCRYPTION_KEY`. Vacía: no se pueden crear endpoints (503). Cambiarla deja ilegibles los secretos viejos. |
| `WEBHOOKS.TIMEOUT_MS` | `10000` | Timeout de toda la llamada. |
| `WEBHOOKS.MAX_ATTEMPTS` | `6` | Intentos antes de `failed`. |
| `WEBHOOKS.MAX_RESPONSE_BYTES` | `2048` | Cuánto de la respuesta se guarda. |
| `WEBHOOKS.BLOCK_PRIVATE_NETWORKS` | `"auto"` | `"auto"` = bloquea solo en producción. |
| `WEBHOOKS.ALLOWED_HOSTS` | `[]` | Hosts permitidos aunque sean privados (un servicio interno de confianza). |
| `WEBHOOKS.MAX_ENDPOINTS_PER_USER` | `10` | Límite por usuario. |
| `WEBHOOKS.RETENTION_DAYS` | `30` | El job diario `tenshi:purge-webhook-deliveries` borra las filas más viejas. |

## 4. Por qué se hizo así

**Decisión: las entregas pasan por la cola durable** en vez de llamar al receptor dentro de la petición que causó el evento. El pago del usuario no debe esperar a un servidor de terceros lento (ni fallar por su culpa), y la cola da reintentos, un lease y un estado `dead` visible gratis. *Costo:* la entrega es **al menos una vez**, así que el receptor debe saltarse los duplicados con `Tenshi-Event-Id`.

**Decisión: HMAC con una marca de tiempo dentro de la firma** (`t=...,v1=...`, el formato que popularizó Stripe). Una firma sobre el cuerpo solo se podría copiar y reproducir para siempre; con la marca de tiempo dentro, el receptor rechaza todo lo que tenga más de 5 minutos.

**Decisión: el secreto se muestra una vez y se guarda cifrado** (`SecretBox`, atado al dueño). Una filtración de la base de datos no revela secretos utilizables, pero no puedes recuperar uno perdido: lo rotas.

**Decisión: revisar la regla SSRF dos veces** (al guardar y al conectar). *Descartado:* revisar solo al guardar, que un cambio de DNS después de guardar derrota. *Costo:* un receptor interno legítimo debe estar en `ALLOWED_HOSTS`.

**Decisión: sin redirecciones.** Una URL pública podría responder `302 http://10.0.0.5/`; tratar cualquier 3xx como un fallo cierra esa puerta.

## 5. Qué protege

- **Webhooks falsificados o alterados:** HMAC-SHA256 con el secreto del endpoint; el receptor compara en tiempo constante.
- **Repetición (replay):** la marca de tiempo va firmada y la tolerancia es de 5 minutos.
- **SSRF y DNS rebinding:** la doble revisión y la ausencia de redirecciones (arriba).
- **Un receptor lento u hostil:** timeout, tamaño de respuesta limitado, `MAX_ENDPOINTS_PER_USER`.
- **Fugas de datos entre usuarios:** un endpoint recibe solo los eventos sobre su dueño; el endpoint de otro usuario responde 404; el secreto nunca se devuelve después de crearlo y nunca se registra en logs.
- **Entregas duplicadas:** un job por entrega (idempotency key) y un `event_id` estable para el receptor.
- **Tormentas de reintentos:** backoff exponencial con jitter de la cola; los errores permanentes se saltan los reintentos.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/WebhookBasics.test.ts` | `describe('Tenshi-Signature')`: `verifies the body, the secret and the age of the timestamp`. `describe('SSRF guard')`: `refuses loopback, private, link-local, CGNAT, reserved and multicast addresses, also IPv4 inside IPv6`; `the lookup of the connection checks again (no DNS rebinding)`. `describe('the HTTP sender')`: `a 5xx, a redirect, a timeout, a refused connection and an invalid URL are failures`. |
| `test/e2e/Webhooks.e2e.test.ts` | `a ping is signed with the secret of the endpoint; the receiver verifies it`; `an event goes to the endpoints that want it: the owner of the payment and the admin, never another user`; `a receiver that fails is retried until the last attempt; the delivery fails and can be sent again`; `rotating the secret: the old one stops verifying`; `SSRF at the moment of the connection`. |

## 7. Para entrevistas

**P:** ¿Cómo sabe el receptor que un webhook de verdad viene de ti?
**R:** Cada entrega lleva `Tenshi-Signature: t=<time>,v1=<HMAC-SHA256(secret, "<t>.<raw body>")>`. Solo quien tiene el secreto del endpoint puede producirla. El receptor la recalcula con el cuerpo crudo y compara en tiempo constante.

**P:** ¿Por qué la marca de tiempo es parte del texto firmado?
**R:** Para frenar los ataques de repetición (replay). Si solo se firmara el cuerpo, un atacante que capturó una petición válida podría reenviarla para siempre. Con la marca de tiempo firmada, el receptor rechaza las peticiones con más de unos pocos minutos.

**P:** ¿Qué es SSRF y cómo se previene aquí?
**R:** El servidor consulta una URL elegida por un usuario, así que podría apuntar a servicios internos. Tenshi rechaza las direcciones privadas, de loopback y link-local tanto cuando se guarda la URL como al conectar, usando la IP ya revisada (contra el DNS rebinding), y nunca sigue redirecciones.

**P:** ¿Qué garantía de entrega dan los webhooks?
**R:** Al menos una vez. Los jobs se reintentan y un worker puede morir después de enviar pero antes de guardar el resultado, así que el mismo evento puede llegar dos veces. Los receptores deben ser idempotentes, usando `Tenshi-Event-Id`.

**P:** ¿Por qué no enviar el webhook directamente cuando el pago tiene éxito?
**R:** El flujo del pago dependería de la velocidad y la disponibilidad de un servidor de terceros. Escribir una fila de entrega más un job es rápido y local, y la cola se encarga de los reintentos.

## 8. Pruébalo tú

Corre las pruebas unitarias de la firma y de SSRF (no necesitas base de datos):

```bash
npx jest test/unit/WebhookBasics.test.ts
```

Observa que pasa `refuses loopback, private, link-local, CGNAT, reserved and multicast addresses, also IPv4 inside IPv6`. Para el flujo completo (necesita la base de datos de pruebas, mira [TESTING](../TESTING.md)):

```bash
npx jest test/e2e/Webhooks.e2e.test.ts --runInBand
```

Lee `a ping is signed with the secret of the endpoint; the receiver verifies it`: la prueba arranca un receptor HTTP pequeño, crea un endpoint, le hace ping, ejecuta la cola y verifica el encabezado con `verifyWebhookSignature`.

---
**Anterior:** [Prompts y evals](prompts-and-evals.md) · **Siguiente:** [Uploads (tus), archivos e importaciones](uploads.md) · **Índice:** [Índice de la documentación](../README.md)
