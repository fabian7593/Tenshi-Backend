# Webhooks

> **Módulos cubiertos:** `webhooks`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 18 min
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

Un «webhook» es una llamada HTTP que **tu servidor le hace al servidor de otra persona** cuando algo ocurre («un pago tuvo éxito»). El módulo `webhooks` deja que quienes administran un espacio (una empresa, una persona sin empresas o la plataforma) registren una URL, llamada **destino**, y elijan eventos. Cuando ocurre el evento, Tenshi envía un `POST` **firmado** a esa URL, a través de la [cola](queue-and-jobs.md), así que se reintenta si el receptor está caído.

Con los «webhooks» tu SaaS se conecta con lo que sea sin que escribas una integración por herramienta: el cliente pega la dirección que le da Zapier, Make, n8n, un canal de chat o su propio servidor. Los productos grandes funcionan igual: Stripe, GitHub y Shopify envían «webhooks» firmados a las direcciones que registran sus clientes. La sección [3.1](#31-de-quién-son-los-destinos-y-quién-decide) dice de quién son los destinos y quién decide qué.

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
    "organization_id": null,
    "state": "working",
    "off_reason": null,
    "consecutive_failures": 0,
    "failing_since": null,
    "last_delivery": null,
    "created_date": "2026-11-30T00:12:33.000Z",
    "updated_date": "2026-11-30T00:12:33.000Z",
    "secret": "<whsec_...>"
  },
  "info": "Webhook endpoint created. Keep the secret now: it is shown only once"
}
```

| Campo | Significado |
|---|---|
| `events` | Lo que quiere el endpoint. `["*"]` significa todos. Nombres permitidos: el catálogo, `GET /webhooks/events` (sección [3.2](#32-el-catálogo-de-eventos)). |
| `is_active` | Páusalo con `PUT /webhooks/endpoints/:id { "is_active": false }` (las entregas pendientes se cancelan) y reanúdalo con `true`. |
| `organization_id` | La empresa a la que pertenece el destino (con empresas), o `null` (una persona sin empresas, o la plataforma). |
| `state` | `working` (funciona); `failing` (la última entrega falló, desde `failing_since`); `paused` (lo pausó una persona); `paused_by_itself` (se pausó solo después de `WEBHOOKS.PAUSE_AFTER_FAILURES` entregas fallidas seguidas, `off_reason: "failures"`). |
| `last_delivery` | Cómo salió la entrega más nueva: `{ arrived, is_test, date }`; `null` cuando no se envió nada últimamente. Una prueba que falla no cambia `state` (no es un aviso que se perdió), así que una pantalla debe decir «funciona» solo cuando `state` es `working` **y** `last_delivery.arrived` es true. |
| `secret` | `whsec_` más 256 bits aleatorios. **Se muestra una sola vez** (al crear y al rotar). Tenshi lo guarda cifrado; un `GET` posterior no lo devuelve. |

Una dirección privada se rechaza cuando la guardas (protección contra SSRF):

```json
{
  "status": { "id": 6, "message": "Validations Error", "http_code": 400 },
  "data": { "reason": "invalid_url", "problem": "private" },
  "info": "The webhook URL points to a private or local address (10.0.0.5): use a public address, or add the host to WEBHOOKS.ALLOWED_HOSTS if you trust it"
}
```

`problem` dice qué está mal, para que una pantalla lo diga en palabras junto a la dirección: `invalid` (no es una dirección),
`scheme` (no es http ni https), `https_only` (http en producción), `credentials` (lleva usuario o contraseña), `too_long`, `not_found`
(el sitio no existe) o `private`.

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
| `GET /webhooks/events` | El catálogo: los eventos de este espacio con sus textos y ejemplos, de quién son los destinos (`space`), si el plan incluye «webhooks» (`state`) y los límites. |
| `GET/POST /webhooks/endpoints` | Listar los destinos del espacio / crear uno. |
| `GET/PUT/DELETE /webhooks/endpoints/:id` | Leer / cambiar (`url`, `events`, `description`, `is_active`) / borrar con su registro. |
| `POST /webhooks/endpoints/:id/rotate_secret`, `.../ping` | Nuevo secreto / entrega de prueba. |
| `GET /webhooks/endpoints/:id/deliveries` | El registro. |
| `GET /webhooks/deliveries/:id` | Una entrega (la pantalla sigue una prueba hasta que termina); `reason` dice con un código por qué no llegó. |
| `POST /webhooks/deliveries/:id/redeliver` | Enviar otra vez (`409` con `reason: "paused"` mientras el destino está en pausa). |

Todas usan el permiso `webhook.manage` (alcance `organization`, dado a los roles `admin` y `owner`). Cada quien trabaja con los destinos de **su espacio**; un destino de otro espacio responde 404, como si no existiera. El super admin trabaja con el espacio de la plataforma; con `?space=platform` lo dice de forma explícita (cualquier otro recibe 403).

## 3. Cómo funciona por dentro

```mermaid
sequenceDiagram
    participant E as Bus de eventos (payment.succeeded)
    participant D as WebhookDispatcher
    participant Q as Cola (job webhook.deliver)
    participant J as WebhookDeliveryJob
    participant R as Receptor
    E->>D: evento + payload
    D->>D: ¿qué endpoints activos lo quieren? (solo los del dueño, el admin recibe todo)
    D->>Q: fila en webhook_deliveries + job
    Q->>J: corre (si falla, reintenta con backoff)
    J->>J: descifra el secreto, revisa la URL, firma el body
    J->>R: POST (con timeout, sin redirecciones, conexión segura contra SSRF)
    R-->>J: 2xx = succeeded, cualquier otra cosa = fallo
    J->>J: registra el intento (estado, código, duración)
```

1. **Suscribir.** El módulo suscribe el dispatcher a cada evento de `WEBHOOKS.EVENTS` (y otra vez cuando cambia la configuración, sin reiniciar).
2. **Despachar.** Por cada endpoint activo que escucha el evento: una fila en `webhook_deliveries` y un job de la cola `webhook.deliver` (nombre de cola `webhooks`, idempotency key `webhook-delivery:<id>`, `maxAttempts = WEBHOOKS.MAX_ATTEMPTS`).
3. **Quién recibe qué.** Un destino de una empresa recibe solo los eventos cuyo `payload.organizationId` es esa empresa, sin importar quién lo creó. Un destino de la plataforma (el super admin) recibe todos los eventos, de todas las empresas. Un destino de una persona sin empresas recibe solo los eventos sobre esa persona (`payload.userId`). Cuando deciden los planes (`WEBHOOKS.BY_PLAN`), una empresa o persona cuyo plan no incluye la función `webhooks` no recibe nada.
4. **Enviar.** `tenshi/webhooks/WebhookSender.ts` hace el POST del cuerpo con un timeout, **nunca sigue redirecciones** (un 3xx cuenta como fallo) y lee solo los primeros bytes de la respuesta.
5. **Reintentar.** Estado 2xx = `succeeded`. Cualquier otra cosa lanza un error, así que la cola reintenta con backoff exponencial. Después del último intento la entrega queda `failed` (y el job `dead`). Un endpoint borrado o en pausa cancela sus entregas pendientes (un job muerto que se vuelve a correr desde la pantalla de las tareas dice entonces `canceled`, no terminado). Una URL rechazada por el guardia SSRF, o un secreto que no se puede descifrar, **no se reintenta** (`PermanentJobError`).
6. **Pausarse solo.** Cada entrega que termina `failed` suma uno a `consecutive_failures`; una que llega lo devuelve a 0. Cuando llega a `WEBHOOKS.PAUSE_AFTER_FAILURES` (20 por defecto), el destino se pausa (`off_reason: "failures"`) y sus administradores reciben una vez el aviso `WEBHOOK_PAUSED` (el dueño y los administradores de la empresa, o la persona, o el super admin), con un botón a la pantalla. Una prueba («ping») nunca cuenta, y se envía aunque el destino esté en pausa, para que el administrador compruebe el arreglo antes de reanudarlo.

**Guardia SSRF** (`tenshi/webhooks/SsrfGuard.ts`). SSRF = falsificación de peticiones desde el servidor (server-side request forgery): el usuario elige la URL pero *nuestro servidor* hace la llamada, así que sin cuidado podría apuntarla a `http://169.254.169.254` (metadatos de la nube) o a `http://localhost:3306`. El guardia revisa la URL cuando se guarda **y otra vez al conectar** (`guardedLookup`): la IP que se revisó es la IP que se usa, así que un DNS rebinding no puede cambiarla. Rechaza rangos de loopback, privados, link-local, carrier-grade NAT, multicast y reservados, también IPv4 escondido dentro de IPv6, y en producción solo permite `https` y nada de `user:password@`.

**Configuración** (mira [CONFIGURATION](../CONFIGURATION.md)):

| Clave | Por defecto | Significado |
|---|---|---|
| `MODULES.webhooks` | `true` | Depende de `queue`. Apagado: las rutas responden 404. |
| `WEBHOOKS.EVENTS` | los 18 eventos del catálogo | Eventos a los que se puede suscribir (sección 3.2). |
| `WEBHOOKS.ENCRYPTION_KEY` | valor solo para desarrollo | Cifra los secretos de los endpoints. Defínela en producción con la variable de entorno `TENSHI_WEBHOOKS_ENCRYPTION_KEY`. Vacía: no se pueden crear endpoints (503). Cambiarla deja ilegibles los secretos viejos. |
| `WEBHOOKS.TIMEOUT_MS` | `10000` | Timeout de toda la llamada. |
| `WEBHOOKS.MAX_ATTEMPTS` | `6` | Intentos antes de `failed`. |
| `WEBHOOKS.MAX_RESPONSE_BYTES` | `2048` | Cuánto de la respuesta se guarda. |
| `WEBHOOKS.BLOCK_PRIVATE_NETWORKS` | `"auto"` | `"auto"` = bloquea solo en producción. |
| `WEBHOOKS.ALLOWED_HOSTS` | `[]` | Hosts permitidos aunque sean privados (un servicio interno de confianza). |
| `WEBHOOKS.MAX_ENDPOINTS_PER_USER` | `10` | Límite de una persona sin empresas, y de la plataforma. |
| `WEBHOOKS.MAX_ENDPOINTS_PER_ORGANIZATION` | `10` | Límite por empresa (todos sus administradores juntos). |
| `WEBHOOKS.PAUSE_AFTER_FAILURES` | `20` | Entregas fallidas seguidas antes de que un destino se pause solo. `0` = nunca. |
| `WEBHOOKS.BY_PLAN` | `true` | Con la facturación encendida, deciden los planes: solo los planes cuyas funciones incluyen `webhooks` pueden usarlos. `false` = todos pueden. |
| `WEBHOOKS.RETENTION_DAYS` | `30` | El job diario `tenshi:purge-webhook-deliveries` borra las filas más viejas. |

### 3.1 De quién son los destinos, y quién decide

Un destino vive en uno de tres **espacios**. Tenshi elige el espacio según quién pregunta, nunca según el cuerpo de la petición:

| El SaaS | Espacio | Quién lo administra | Dónde en la pantalla | Qué recibe |
|---|---|---|---|---|
| Con empresas (B2B: paga un equipo, como Slack, Notion o HubSpot) | La empresa | Su dueño y sus administradores (`webhook.manage`) | Empresa, Webhooks | Solo los eventos de esa empresa |
| Sin empresas (B2C: una persona paga y lo usa, como Spotify o Duolingo) | La persona | Cada persona cuyo rol tiene `webhook.manage` | Cuenta, Webhooks | Solo los eventos sobre esa persona |
| Cualquiera | La plataforma | El super admin (tú, el dueño del SaaS) | Plataforma, Integraciones, Webhooks | Todos los eventos, de todas las empresas |

Un destino de una empresa **pertenece a la empresa**, no al administrador que lo creó: los demás administradores lo ven y lo cambian, sigue funcionando cuando quien lo creó deja el equipo, y su secreto se cifra con una clave atada a la empresa. Cuando las empresas están apagadas, un destino es de la persona, como antes.

**Quién es quién** (con empresas):

| Rol | Quién es | Qué puede hacer con los «webhooks» | Qué debería hacer |
|---|---|---|---|
| Super admin | El dueño del SaaS | Sus propios destinos, que reciben todas las empresas; decidir qué planes incluyen «webhooks» | Enviar los pagos y las suscripciones nuevas a su propia hoja de contabilidad o a su CRM |
| Dueño de una empresa | El cliente que paga | Los destinos de su empresa | Conectar sus herramientas: una hoja de cálculo, un canal de chat, su propio servidor |
| Administrador de una empresa | Una persona de confianza del equipo | Lo mismo que el dueño | Mantener los destinos funcionando; reanudar uno que se pausó |
| Miembro | Una persona que usa el producto | Nada: no ve las direcciones ni los secretos | Usar el producto; sus acciones producen los eventos |

Sin empresas no existe el nivel de la empresa: por defecto `webhook.manage` va a los roles `admin` y `owner`. Un SaaS B2C que quiere que cada persona conecte sus propias herramientas le da `webhook.manage` al rol de cliente en la pantalla de roles.

**Quién decide qué.** Cuatro niveles; cada uno solo puede reducir lo que permite el nivel de arriba:

| Nivel | Quién | Qué decide sobre los «webhooks» |
|---|---|---|
| 1. El proyecto | Quien construye y opera el SaaS | Si existen los «webhooks» (`MODULES.webhooks`) y qué eventos existen (`WEBHOOKS.EVENTS`, más los eventos de la aplicación, sección 3.3) |
| 2. El super admin | El dueño del SaaS | Qué planes incluyen «webhooks»: la función `webhooks` de cada plan (solo cuando `WEBHOOKS.BY_PLAN` es `true` y la facturación está encendida) |
| 3. Una empresa | Su dueño o un administrador | Sus destinos, los eventos de cada uno, y pausar o reanudar cada uno |
| 4. Una persona | Cada quien | Sin empresas, sus propios destinos; con empresas, nada aquí |

Apagado en el proyecto significa que no existe: las rutas responden 404 y la web no lo muestra en ningún lado. **No estar en el plan no es lo mismo que estar apagado:** las rutas responden, `GET /webhooks/events` dice `state: "not_in_plan"`, crear o probar un destino responde `403` con `data: { reason: "not_in_plan", feature: "webhooks" }`, la pantalla muestra «Cambiar de plan», y no se entrega ningún evento a esa empresa hasta que su plan incluya «webhooks». Sus destinos se quedan; puede verlos y borrarlos. Los destinos de la plataforma nunca los limita un plan.

### 3.2 El catálogo de eventos

`GET /webhooks/events` responde, en el idioma de la persona (`Accept-Language`):

```json
{
  "space": "organization",
  "state": "on",
  "limits": { "max_endpoints": 10, "used": 1, "pause_after_failures": 20, "max_attempts": 6 },
  "groups": [{ "key": "team", "name": "Equipo", "names": { "en": "Team", "es": "Equipo" } }],
  "events": [
    {
      "name": "organization.member_added", "group": "team", "version": 1,
      "title": "Alguien entró al equipo",
      "description": "Una persona pasó a ser miembro de la empresa, con una invitación o agregada por un admin.",
      "texts": { "en": { "title": "...", "description": "..." }, "es": { "title": "...", "description": "..." } },
      "example": { "id": "evt_...", "type": "organization.member_added", "created_at": "...", "data": { "organizationId": "...", "userId": "..." } }
    }
  ]
}
```

| Grupo | Eventos |
|---|---|
| Pagos | `payment.succeeded`, `payment.failed`, `payment.refunded` |
| Suscripciones | `subscription.activated`, `subscription.renewed`, `subscription.past_due`, `subscription.canceled`, `subscription.expired` |
| Equipo (solo con empresas) | `organization.member_added`, `organization.member_removed`, `organization.invitation_accepted` |
| Importaciones | `import.finished`, `import.failed` |
| IA y tareas | `ai_run.waiting_approval`, `ai_run.finished`, `schedule.finished`, `schedule.failed` |
| El chat para clientes | `customer_chat.message_left` |

Un evento cuyo módulo está apagado (por ejemplo `import.*` sin `uploads`) no se ofrece. Cada payload lleva solo ids y datos pequeños, más `organizationId`; nunca un secreto, un correo ni un registro entero: el receptor le pide el resto a la API. Los textos viven en `tenshi/data/json/i18n/webhooks.<idioma>.json`; los nombres y ejemplos en `tenshi/webhooks/WebhookCatalog.ts`.

### 3.3 Agregar un evento de tu aplicación

Quien desarrolla hace que un evento de su propia aplicación salga como «webhook» en tres pasos. Ejemplo: un SaaS de reservas para restaurantes envía `reservation.created`.

1. **Declararlo** en el módulo, con su grupo, sus textos y un ejemplo (`onLoad` de `defineModule` es un buen lugar):

   ```ts
   import { declareWebhookEvent, declareWebhookGroup } from "@TenshiJS/webhooks";

   declareWebhookGroup("reservations", { en: "Reservations", es: "Reservas" });
   declareWebhookEvent({
       name: "reservation.created", group: "reservations", version: 1,
       texts: {
           en: { title: "A reservation was made", description: "A guest booked a table." },
           es: { title: "Se hizo una reserva", description: "Un cliente reservó una mesa." },
       },
       example: { reservationId: 81, organizationId: "6f1c2b8e-...", people: 4 },
   });
   ```

2. **Publicarlo** en el bus de eventos con `organizationId` (con empresas) y `userId`, para que llegue a los destinos correctos: `eventBus.publish("reservation.created", { reservationId, people, userId, organizationId, context })`.
3. **Listarlo** en `WEBHOOKS.EVENTS` de `tenshi-config.json`. Un idioma sin textos lee los de inglés; un evento que nadie describió va al grupo «Otros» con su nombre como título.

El skill `tenshi-module` pregunta qué eventos de un módulo nuevo salen como «webhooks».

## 4. Por qué se hizo así

**Decisión: las entregas pasan por la cola durable** en vez de llamar al receptor dentro de la petición que causó el evento. El pago del usuario no debe esperar a un servidor de terceros lento (ni fallar por su culpa), y la cola da reintentos, un lease y un estado `dead` visible gratis. *Costo:* la entrega es **al menos una vez**, así que el receptor debe saltarse los duplicados con `Tenshi-Event-Id`.

**Decisión: HMAC con una marca de tiempo dentro de la firma** (`t=...,v1=...`, el formato que popularizó Stripe). Una firma sobre el cuerpo solo se podría copiar y reproducir para siempre; con la marca de tiempo dentro, el receptor rechaza todo lo que tenga más de 5 minutos.

**Decisión: el secreto se muestra una vez y se guarda cifrado** (`SecretBox`, atado al dueño). Una filtración de la base de datos no revela secretos utilizables, pero no puedes recuperar uno perdido: lo rotas.

**Decisión: revisar la regla SSRF dos veces** (al guardar y al conectar). *Descartado:* revisar solo al guardar, que un cambio de DNS después de guardar derrota. *Costo:* un receptor interno legítimo debe estar en `ALLOWED_HOSTS`.

**Decisión: sin redirecciones.** Una URL pública podría responder `302 http://10.0.0.5/`; tratar cualquier 3xx como un fallo cierra esa puerta.

**Decisión: un destino de una empresa pertenece a la empresa,** y un evento le llega por el `organizationId` del evento, no por la persona que creó el destino. *Descartado:* dejar los destinos personales dentro de una empresa, lo que deja al equipo a ciegas cuando quien lo creó se va, y deja que un evento de la empresa A llegue al destino de un administrador porque la misma persona también trabaja en la empresa B. *Costo:* cada evento que una empresa deba recibir tiene que llevar `organizationId`.

**Decisión: pausarse solo después de muchas fallas seguidas,** con un solo aviso. Si no, un receptor que desapareció para siempre llenaría la cola de reintentos sin fin y nadie se enteraría. Stripe y GitHub hacen lo mismo con los endpoints que fallan una y otra vez. Una prueba nunca cuenta, así que una prueba fallida no puede pausar un destino.

## 5. Qué protege

- **Webhooks falsificados o alterados:** HMAC-SHA256 con el secreto del endpoint; el receptor compara en tiempo constante.
- **Repetición (replay):** la marca de tiempo va firmada y la tolerancia es de 5 minutos.
- **SSRF y DNS rebinding:** la doble revisión y la ausencia de redirecciones (arriba).
- **Un receptor lento u hostil:** timeout, tamaño de respuesta limitado, `MAX_ENDPOINTS_PER_USER`.
- **Fugas de datos entre empresas y usuarios:** un destino de una empresa recibe solo los eventos de esa empresa; uno de una persona, solo los eventos sobre esa persona; un destino de otro espacio responde 404; el secreto nunca se devuelve después de crearlo y nunca se registra en logs.
- **Un receptor que desapareció:** el destino se pausa solo después de `PAUSE_AFTER_FAILURES` entregas fallidas seguidas y se avisa a sus administradores.
- **Entregas duplicadas:** un job por entrega (idempotency key) y un `event_id` estable para el receptor.
- **Tormentas de reintentos:** backoff exponencial con jitter de la cola; los errores permanentes se saltan los reintentos.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/WebhookBasics.test.ts` | `describe('Tenshi-Signature')`: `verifies the body, the secret and the age of the timestamp`. `describe('SSRF guard')`: `refuses loopback, private, link-local, CGNAT, reserved and multicast addresses, also IPv4 inside IPv6`; `the lookup of the connection checks again (no DNS rebinding)`. `describe('the HTTP sender')`: `a 5xx, a redirect, a timeout, a refused connection and an invalid URL are failures`. |
| `test/unit/WebhookCatalog.test.ts` | `every event Tenshi offers has a group, a title and a description in every language, and an example`; `an application declares its own events and groups; one nobody described goes to "other"`; `counts only deliveries that ended failed; at the limit it pauses once and tells it; a test never counts`. |
| `test/e2e/WebhooksMulti.e2e.test.ts` | `REQUIRED: a destination of company A never receives an event of company B (and the API never shows it)`; `the limit is per company`; `a destination that keeps failing pauses by itself after PAUSE_AFTER_FAILURES deliveries and its admins are told`; `the plans decide: a company whose plan does not include webhooks sees "not in plan" and gets nothing`. |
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
**Anterior:** [Los contactos de la página de inicio](leads.md) · **Siguiente:** [Uploads (tus), archivos e importaciones](uploads.md) · **Índice:** [Índice de la documentación](../README.md)
