# Notificaciones y correo

> **Módulos cubiertos:** `notification`, `email`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 11 min
> English: [original](../../en/modules/notifications-and-email.md)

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

El **servicio de correo** envía correos a través de un proveedor que tú elijas (SMTP, Resend, Brevo, o `log` para no enviar nada). El módulo de **notificaciones** guarda las plantillas de notificación («pedido enviado») y lo que recibió cada usuario.

Juntos cubren la necesidad habitual: avisarle algo a un usuario dentro de la aplicación (una fila de notificación) y, si el usuario lo permite, también por correo.

## 2. Un ejemplo pequeño y completo

El administrador crea una plantilla de notificación, se la envía a un usuario y manda un correo libre. En la configuración de desarrollo el proveedor es `log`, así que ningún correo sale de verdad.

**Paso 1, crear la plantilla.** `required_send_email` dice que esta notificación también va por correo.

```bash
curl -X POST http://localhost:3000/notification/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "ORDER_SHIPPED", "subject": "Your order shipped", "email_message": "Your order is on its way", "required_send_email": true }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 179,
    "code": "ORDER_SHIPPED",
    "type": "GENERAL",
    "subject": "Your order shipped",
    "email_message": "Your order is on its way",
    "notification_message": "",
    "another_message": "",
    "required_send_email": 1,
    "email_template": null,
    "action_text": null,
    "action_url": null,
    "language": "en",
    "text_from_email_message_json": 0,
    "created_date": "2026-11-30T00:08:37.000Z"
  },
  "info": "Insert Entry Successful"
}
```

(El código capturado tenía un prefijo de prueba; aquí está acortado.)

| Campo | Significado |
|---|---|
| `code` | El nombre único de la plantilla. Otro código la encuentra con él. |
| `subject`, `email_message` | Los textos del correo. `notification_message` y `another_message` son para la notificación dentro de la aplicación. |
| `required_send_email` | `1`: este tipo de notificación también se envía por correo. |
| `email_template` | La plantilla HTML que se usa; `null` significa la genérica. |
| `language` | Por defecto es `SERVER.DEFAULT_LANGUAGE`. |
| `text_from_email_message_json` | `1`: toma el asunto y los textos de los archivos JSON de idioma en vez de la fila. |

**Paso 2, dársela a un usuario.** Los textos que omitas salen de la plantilla.

```bash
curl -X POST http://localhost:3000/usernotification/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "user_receive_id": "01e5c477-744e-4fee-89c0-c821ee8c4002", "notification_code": "ORDER_SHIPPED" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 183,
    "user_send": null,
    "user_receive": "01e5c477-744e-4fee-89c0-c821ee8c4002",
    "notification": "ORDER_SHIPPED",
    "payload": null,
    "subject": "Your order shipped",
    "another_message": "",
    "email_message": "Your order is on its way",
    "notification_message": "",
    "is_read": false,
    "created_date": "2026-11-30T00:08:37.000Z"
  },
  "info": "Insert Entry Successful"
}
```

La respuesta trae solo los ids de los usuarios, nunca sus filas. El usuario la marca como leída con `PUT /usernotification/is_read?id=183`.

**Paso 3, un correo libre** para un usuario:

```bash
curl -X POST http://localhost:3000/email/send_email \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "email": "ana@example.com", "subject": "Hello", "body_message": "Welcome to the app" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": null,
  "info": "Send Mail Successful"
}
```

Un correo que no corresponde a una cuenta da 404. `POST /email/send_email_all_users` envía a cada usuario **activo** que coincida con los filtros de la consulta (`gender`, `country_code`, `role`, `first_name`, `last_name`); el cuerpo lleva `subject` y `body_message`.

## 3. Cómo funciona por dentro

**Dos capas.** Las rutas son la parte delgada. El trabajo real del correo está en el núcleo, `tenshi/services/EmailServices/`, para que cualquier módulo (auth, notification...) pueda enviar un correo.

```mermaid
flowchart LR
    R[Route / event] --> N[sendEmailAndUserNotification]
    N --> P{User preferences allow email?}
    P -->|yes| T[getEmailTemplate: HTML + language + variables]
    T --> S[EmailService.sendEmail]
    S -->|USE_QUEUE false| X[Transporter]
    S -->|USE_QUEUE true| Q[(Queue job email.send)]
    Q --> X
    X --> SMTP[smtp] & RES[resend] & BRE[brevo] & LOG[log]
    N --> U[(user_notifications row)]
```

**Adapter y Factory.** El mismo patrón de los adaptadores de base de datos (mira [PATTERNS](../PATTERNS.md)):

| Pieza | Archivo |
|---|---|
| La interfaz `IEmailTransporter { sendMail(options): Promise<boolean> }` | `tenshi/services/EmailServices/Interfaces/IEmailTransporter.ts` |
| Una clase por proveedor | `tenshi/services/EmailServices/Transporters/` (`SmtpTransporter`, `ResendTransporter`, `BrevoTransporter`, `LogTransporter`) |
| La fábrica, que lee `EMAIL.PROVIDER` | `tenshi/services/EmailServices/EmailTransporterFactory.ts` |
| El servicio (un singleton) | `tenshi/services/EmailServices/EmailService.ts` |

**Proveedores y configuración** (mira [CONFIGURATION](../CONFIGURATION.md)):

| `EMAIL.PROVIDER` | Necesita | Notas |
|---|---|---|
| `smtp` (por defecto) | `HOST`, `PORT` (587), `SECURE`, `AUTH_USER`, `AUTH_PASSWORD` | Cualquier servidor SMTP. No viene ninguno incluido. |
| `resend` | `RESEND_API_KEY` | API HTTP, sin SDK, con un timeout. |
| `brevo` | `BREVO_API_KEY` | API HTTP v3, la llave solo va en el encabezado `api-key`. |
| `log` | nada | No envía nada. Renderiza el correo (una plantilla rota igual falla) y cuenta. |

Otras claves: `EMAIL_FROM` (por defecto `no-reply@example.com`; puede ser `Name <address>`) y `USE_QUEUE` (por defecto `false`). Los secretos vienen del entorno (`TENSHI_EMAIL_AUTH_USER`, `TENSHI_EMAIL_AUTH_PASSWORD`, `TENSHI_EMAIL_RESEND_API_KEY`, `TENSHI_EMAIL_BREVO_API_KEY`, `TENSHI_EMAIL_FROM`), nunca del archivo de configuración del repositorio.

**Un proveedor sin su configuración se convierte en `log`**, con una advertencia al arrancar que nombra la clave que falta (nunca su valor). Nada se envía por sorpresa, y la aplicación nunca se cae por la configuración del correo. Un nombre de proveedor desconocido sí lanza un error.

**Envío.** `EmailService.sendEmail(options)` nunca lanza un error: un fallo se registra y el método responde `false`. Cada correo es **multipart** (HTML y una versión de texto plano hecha desde el HTML por `PlainText.ts`). El encabezado `From` se construye para que un nombre no pueda inyectar otro encabezado (`buildFromHeader`).

**La opción de la cola.** Con `EMAIL.USE_QUEUE=true` el correo se convierte en un job `email.send` de la cola durable (mira [Cola y trabajos](queue-and-jobs.md)) y `sendEmail` responde `true` cuando el job ya se escribió. El worker lo envía y reintenta con backoff cuando el proveedor falla, así que un proveedor caído por un rato no pierde ningún correo. Si el job no se puede escribir (por ejemplo, el módulo de cola no está instalado), el método responde `false`.

**Cambiar el proveedor sin reiniciar.** Una recarga de la configuración (mira [Plataforma](platform.md)) construye el transporter otra vez (`EmailService.refreshFromConfig`), a menos que la aplicación haya puesto el suyo con `EmailService.useTransporter(...)`.

**Plantillas.** Archivos HTML en `tenshi/templates/` (`genericTemplateEmail.html`, `registerEmail.html`, `forgotPasswordEmail.html`, ...). Las rutas son `URL_FILES.TEMPLATES_PATH` y `URL_FILES.EMAIL_LANGUAGES_PATH`. `getEmailTemplate(name, language, variables)` (`tenshi/utils/htmlTemplateUtils.ts`):

1. carga `emailMessages.<language>.json` (si no existe usa `en`) y rellena los marcadores `{{ key }}` con esos textos;
2. rellena los marcadores de la empresa (`companyName`, `companyLogo`, `companyDomain`, `year`) desde `COMPANY.*`;
3. rellena tus variables (`userName`, `emailSubject`, `emailContent`...).

Para agregar un idioma, agrega `emailMessages.<code>.json`. Para agregar una plantilla, agrega el archivo HTML y pon su nombre (sin `.html`) en `Notification.email_template`.

**Notificaciones y preferencias.** `sendEmailAndUserNotification` (`tenshi/builtin/notification/utils/NotificationUtils.ts`) es la función que debes llamar desde tu código:

1. busca la plantilla por código;
2. lee las **preferencias** del receptor (`notification_channels`, mira [Plataforma](platform.md)): los canales `email` e `in_app` que permite para ese código, con `"*"` para los demás;
3. cuando la plantilla tiene `required_send_email` y el usuario permite el correo, renderiza la plantilla en el idioma de las preferencias del usuario y la envía;
4. cuando el usuario permite `in_app`, guarda la fila de `user_notifications`.

Importante: `POST /usernotification/add` solo **guarda** la fila; no envía el correo. El correo sale cuando tu código (o un suscriptor) llama a `sendEmailAndUserNotification`.

**Una notificación entre módulos: el mensaje de bienvenida.** Nadie llama al módulo de notificaciones durante el registro. El módulo auth publica `user.registered`, y `tenshi/builtin/notification/subscribers/WelcomeNotificationSubscriber.ts` reacciona en modo `async`: el registro responde sin esperar, y si el suscriptor falla, el registro no se ve afectado. Para activarlo, crea una plantilla con el código `WELCOME`. Sin ella, el suscriptor no hace nada.

**Rutas y permisos**

| Ruta | Permiso (módulo de rol) |
|---|---|
| `/notification/get`, `get_by_code`, `get_all`, `add`, `edit`, `delete` | `NOTIFICATION` (administrador) |
| `/usernotification/add` | `USER_NOTIFICATION` crear (administrador) |
| `/usernotification/get`, `get_all`, `is_read`, `delete` | `USER_NOTIFICATION` (administrador y cliente; un cliente solo alcanza sus propias filas) |
| `POST /email/send_email`, `/email/send_email_all_users` | `SEND_MAIL` (administrador) |

## 4. Por qué se hizo así

- **Decisión:** el proveedor de correo es una interfaz más una fábrica, y un proveedor al que le falta configuración baja a `log`. Mira el [ADR 0008](../adr/0008-modules-as-single-source-of-truth.md): cada módulo declara sus rutas y permisos en un solo lugar (`defineModule`), y el proveedor de correo sigue la misma forma Adapter + Factory que los adaptadores de base de datos.
- **Alternativa descartada:** un cliente SMTP fijo. Es más corto, pero cada proveedor con API HTTP (Resend, Brevo) exigiría cambios en quienes lo llaman, y las pruebas tendrían que simular la red.
- **Costos aceptados:** `sendEmail` responde `false` en vez de lanzar un error, así que quien ignore el resultado pierde un correo en silencio a menos que use la cola; y las plantillas son un simple reemplazo de texto, no un motor de plantillas completo. Se prefirió algo pequeño y predecible. Además, el suscriptor de bienvenida corre en segundo plano: una caída entre el registro y el suscriptor puede perder el mensaje de bienvenida.
- **La cola es opt-in** porque necesita el módulo de cola y un worker; una aplicación pequeña puede empezar con envío directo.
- **Los canales de notificación pertenecen al usuario**, en `preferences`, para que quien envía no decida contra su elección.

## 5. Qué protege

- **Inyección de encabezados:** al nombre del remitente se le quitan los saltos de línea, las comillas y los paréntesis angulares, y `replyTo` debe ser una sola dirección simple.
- **Secretos:** las llaves de API vienen del entorno; el transporter `log` nunca escribe el cuerpo (contiene enlaces de activación y de restablecimiento); los logs nombran la clave que falta, no su valor; la llave de Brevo solo va en un encabezado.
- **Envíos por sorpresa:** una configuración de desarrollo no puede enviar correos reales por error.
- **Correos perdidos:** la cola reintenta con backoff.
- **Elección del usuario:** canales por tipo de notificación, y el idioma del usuario.
- **Datos del usuario:** las respuestas de `user_notifications` traen solo ids, un cliente solo alcanza sus propias filas, y las filas van en la exportación de privacidad y se borran con la cuenta ([Privacidad](privacy.md)).
- **Queda en tus manos:** las variables se ponen en el HTML tal cual (sin escapar), así que no pases texto no confiable como variable, y reserva el HTML de `body_message` solo para administradores. No pongas secretos ni enlaces de larga duración en el texto de una plantilla.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/EmailTransporters.test.ts` | `describe('transporter factory')`: `never sends by surprise: a provider without settings becomes the log transporter`; `warns once, when it is created (at startup)...`; `the email service never throws and can use the application transporter`. También `builds a From that cannot inject headers` y un `describe` por proveedor (SMTP, Resend, Brevo) que revisa la petición y la respuesta `false` ante un error o un timeout. |
| `test/e2e/EmailProviders.e2e.test.ts` | `register: the confirmation email goes through the provider, in the language of the user (es)`; `forgot password: the reset email goes through the provider (en by default)`. |
| `test/unit/NotificationUtils.test.ts` | `respects the channels the user chose for each kind of notification (and "*" for the others)`; `uses the language of the preferences over the one of the account`; `does not send anything when the user does not exist or the notification has no email`. |
| `test/e2e/ModulesReview.e2e.test.ts` | `email: send_email and send_email_all_users (filters by real columns, only active users); a CUSTOMER gets 403`; `notification: the admin manages them (an edit keeps the fields not sent); a CUSTOMER gets 403`. |
| `test/e2e/AuditPrivacy.e2e.test.ts` | `user.registered: the notification module sends the welcome notification by itself (async subscriber)`. |

## 7. Para entrevistas

**P:** ¿Cómo haces que el envío de correos sea independiente del proveedor?
**R:** Con una interfaz (`IEmailTransporter`) con una clase por proveedor y una fábrica que lee `EMAIL.PROVIDER`: los patrones Adapter y Factory. Quien llama solo conoce `EmailService.sendEmail`. Pasar de SMTP a Resend es un cambio de configuración, incluso en tiempo de ejecución con la recarga en caliente.

**P:** ¿Por qué no se debe enviar un correo dentro de una transacción de base de datos?
**R:** Un correo no se puede revertir, y una transacción puede reintentarse después de un deadlock, así que el correo podría enviarse dos veces o por datos que nunca se confirmaron. Envía después del commit, con un suscriptor a un evento o con la cola.

**P:** ¿Qué le agrega la cola al envío de correos?
**R:** Durabilidad y reintentos. El correo es una fila de job escrita en la base de datos, un worker lo envía, y si el proveedor falla se reintenta con backoff. Sin ella, una caída del proveedor pierde correos.

**P:** ¿Qué pasa si falta la configuración del correo en desarrollo?
**R:** La fábrica construye el transporter `log` y advierte una vez con el nombre de la clave que falta. La aplicación igual arranca y no se envía nada. Un fallo duro bloquearía a los desarrolladores; un envío real en silencio sería peor.

**P:** ¿Cómo te proteges de la inyección de encabezados en el correo?
**R:** Nunca pongas la entrada del usuario en los encabezados tal cual. Tenshi quita los saltos de línea, las comillas y los paréntesis angulares del nombre del remitente, y acepta una sola dirección simple para `replyTo`.

## 8. Pruébalo tú

Corre las pruebas de la fábrica y de los canales de notificación (no necesitas base de datos):

```bash
npx jest test/unit/EmailTransporters.test.ts test/unit/NotificationUtils.test.ts --coverage=false
```

Observa la prueba `never sends by surprise`: muestra que un proveedor sin llave se convierte en el transporter `log`. Luego pon `EMAIL.PROVIDER` en `resend` en una copia de tu configuración sin llave, arranca la aplicación y lee la advertencia (nombra `EMAIL.RESEND_API_KEY` y nunca un valor).

---
**Anterior:** [Privacidad: exportar y borrar](privacy.md) · **Siguiente:** [Plataforma: config, flags, UDC, health, preferencias](platform.md) · **Índice:** [Índice de la documentación](../README.md)
