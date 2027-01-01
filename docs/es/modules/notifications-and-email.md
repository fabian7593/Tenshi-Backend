# Notificaciones y correo

> **Módulos cubiertos:** `notification`, `email`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 18 min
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
| `code` | El nombre de la plantilla. Otro código la encuentra con él. Un código tiene una versión por idioma. |
| `subject`, `email_message` | Los textos del correo. `notification_message` y `another_message` son para la notificación dentro de la aplicación. |
| `required_send_email` | `1`: este tipo de notificación también se envía por correo. |
| `email_template` | La plantilla HTML que se usa; `null` significa la genérica. |
| `language` | El idioma en que están escritos estos textos. Por defecto es `SERVER.DEFAULT_LANGUAGE`; puedes [agregar versiones en otros idiomas](#una-notificación-en-varios-idiomas). |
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
    R[Ruta / evento] --> N[sendEmailAndUserNotification]
    N --> P{¿Las preferencias del usuario permiten el email?}
    P -->|sí| T[getEmailTemplate: HTML + idioma + variables]
    T --> S[EmailService.sendEmail]
    S -->|USE_QUEUE false| X[Transporter]
    S -->|USE_QUEUE true| Q[(Job email.send de la cola)]
    Q --> X
    X --> SMTP[smtp] & RES[resend] & BRE[brevo] & LOG[log]
    N --> U[(fila en user_notifications)]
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
| `outbox` | nada (`OUTBOX_DIR`, por defecto `./.tenshi/outbox`) | **La forma recomendada de probar correos en local.** No envía nada; guarda cada correo como `<fecha>_<destinatario>_<asunto>.html` (ábrelo en el navegador y pulsa el enlace de confirmación o de restablecimiento) y `.eml` (para un cliente de correo). El log solo dice dónde quedó el archivo, nunca el cuerpo. El guardia de arranque de producción lo rechaza y `npm run tenshi config check` explica por qué. |

**Un receptor local como alternativa.** [Mailpit](https://mailpit.axllent.org) es una herramienta externa que recibe SMTP y muestra una bandeja web: la ejecutas tú y usas `EMAIL.PROVIDER: "smtp"` con `HOST: "127.0.0.1"`, `PORT: 1025` y `SECURE: false`. Tenshi no la instala ni la arranca.

Otras claves: `EMAIL_FROM` (por defecto `no-reply@example.com`; puede ser `Name <address>`) y `USE_QUEUE` (por defecto `false`). Los secretos vienen del entorno (`TENSHI_EMAIL_AUTH_USER`, `TENSHI_EMAIL_AUTH_PASSWORD`, `TENSHI_EMAIL_RESEND_API_KEY`, `TENSHI_EMAIL_BREVO_API_KEY`, `TENSHI_EMAIL_FROM`), nunca del archivo de configuración del repositorio.

**Un proveedor sin su configuración se convierte en `log`**, con una advertencia al arrancar que nombra la clave que falta (nunca su valor). Nada se envía por sorpresa, y la aplicación nunca se cae por la configuración del correo. Un nombre de proveedor desconocido sí lanza un error.

### Estado de entrega, novedades y baja

Cada cuenta tiene `users.email_status`, y cada correo declara su **categoría** (`IEmailOptions.category`, `"transactional"` por defecto). `EmailService` revisa el estado de la dirección antes de enviar:

| `email_status` | `transactional` (cuenta y seguridad: confirmación, reinicio, avisos) | `news` (novedades y marketing) |
|---|---|---|
| `ok` (por defecto) | se envía | se envía |
| `unsubscribed` (el usuario pidió no recibir novedades) | se envía | **no se envía** |
| `complained` (el usuario marcó un correo como spam) | se envía | **no se envía** |
| `bounced` (rebote duro: la dirección no recibe) | **no se envía** | **no se envía** |

Lo que no se envía no es un error: `sendEmail` responde `false`, el trabajo de la cola termina (no se reintenta) y `EmailService.metrics()` lo cuenta (`suppressed`, por motivo y por categoría; el log nunca trae la dirección). Una dirección que no es una cuenta nunca se suprime.

**Enviar un correo `news` desde tu proyecto** (Tenshi no trae planificador ni herramienta de campañas: eso es lógica de tu negocio):

```ts
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import { unsubscribeHeaders, unsubscribeUrl } from "@TenshiJS/services/EmailServices/Unsubscribe";

await EmailService.getInstance().sendEmail({
    toMail: user.email,
    subject: "Las novedades del mes",
    message: html,                                   // pon unsubscribeUrl(String(user.id)) en un enlace visible del cuerpo
    category: "news",                                // se omite si el usuario se dio de baja, se quejó o rebotó
    headers: unsubscribeHeaders(String(user.id)),    // List-Unsubscribe y List-Unsubscribe-Post (RFC 8058)
});
```

`POST /email/send_email_all_users` (administradores) ya es un correo `news`. **Baja con un clic:** el enlace va firmado (HMAC con una clave derivada de `JWT.FORGOT_PASS_TOKEN.SECRET_KEY`, sin secreto nuevo; no vence, un correo viejo debe seguir sirviendo) y es público (sin JWT ni API key):

| Ruta | Qué hace |
|---|---|
| `GET /email/unsubscribe/:token` | Una página pequeña en el idioma del usuario con el estado y un botón. **No cambia nada** (un escáner de correo que abre el enlace no da de baja a nadie). Con `Accept: application/json` da el estado en JSON |
| `POST /email/unsubscribe/:token` | El un clic de RFC 8058 (`List-Unsubscribe=One-Click`): `ok` pasa a `unsubscribed`. 200 `data: { email_status, subscribed, language }` (una página para un navegador) |
| `POST /email/resubscribe/:token` | `unsubscribed` pasa a `ok` |

En el correo es un botón aparte, debajo del mensaje («Darme de baja»), y lo lleva todo correo `news`. Un enlace que no es nuestro responde 401 `data: { "reason": "link_invalid" }`. `bounced` y `complained` son hechos del proveedor: ningún enlace ni interruptor los deshace. El usuario también puede encender y apagar las novedades en `PUT /me/profile` (`news_emails`, ver [auth](auth.md)). Todo cambio de estado queda auditado (`user.email_status_changed`).

**Webhooks del proveedor (rebotes y quejas).** `POST /email/webhooks/:provider` es público: la firma del proveedor es la prueba, revisada sobre los bytes exactos recibidos (la ruta conserva el cuerpo crudo). Tenshi trae `resend`, que firma con **Svix**: revisa `svix-id`, `svix-timestamp` (de no más de 5 minutos) y `svix-signature` (HMAC-SHA256 con el secreto `EMAIL.RESEND_WEBHOOK_SECRET`, `TENSHI_EMAIL_RESEND_WEBHOOK_SECRET`, comparado en tiempo constante). En el panel de Resend apunta el webhook a `<backend>/email/webhooks/resend` con los eventos `email.bounced` y `email.complained`. Un rebote **permanente** deja la cuenta en `bounced`, una queja en `complained` (una queja nunca baja a rebote); un rebote temporal, una entrega o una apertura no cambian nada. Respuestas: 200 `data: { events, updated }`, 401 `data: { "reason": "invalid_signature" }`, 400 `invalid_body`, 404 proveedor desconocido, 503 sin el secreto.

**Otro proveedor (por ejemplo Brevo):** escribe una clase que implemente `IEmailWebhookProvider` (`name`, `isConfigured()`, `verify(request)`, `parse(request)` que devuelve `{ status: "bounced" | "complained", email }[]`) y regístrala al arrancar con `registerEmailWebhookProvider(new BrevoWebhookProvider())`: desde entonces existe la ruta `POST /email/webhooks/brevo`. Mira `ResendWebhookProvider` para ver la forma.

**Envío.** `EmailService.sendEmail(options)` nunca lanza un error: un fallo se registra y el método responde `false`. Cada correo es **multipart** (HTML y una versión de texto plano hecha desde el HTML por `PlainText.ts`). El encabezado `From` se construye para que un nombre no pueda inyectar otro encabezado (`buildFromHeader`).

**La opción de la cola.** Con `EMAIL.USE_QUEUE=true` el correo se convierte en un job `email.send` de la cola durable (mira [Cola y trabajos](queue-and-jobs.md)) y `sendEmail` responde `true` cuando el job ya se escribió. El worker lo envía y reintenta con backoff cuando el proveedor falla, así que un proveedor caído por un rato no pierde ningún correo. Si el job no se puede escribir (por ejemplo, el módulo de cola no está instalado), el método responde `false`.

**Cambiar el proveedor sin reiniciar.** Una recarga de la configuración (mira [Plataforma](platform.md)) construye el transporter otra vez (`EmailService.refreshFromConfig`), a menos que la aplicación haya puesto el suyo con `EmailService.useTransporter(...)`.

**Los correos de Tenshi (un solo diseño para todos).** Cada correo se arma con una plantilla base (`tenshi/services/EmailServices/Layout/EmailLayout.ts`): un encabezado oscuro con la marca, una tarjeta clara, un botón con color de texto automático, el enlace en texto debajo del botón y un pie que dice por qué la persona recibió el correo. Está hecha para clientes de correo: tablas, CSS en línea, 600 px como máximo, sin scripts, un logo opcional, una versión de texto plano de cada correo y un modo oscuro donde el cliente soporta `prefers-color-scheme`. `EMAIL.BRAND` cambia el aspecto (ver [CONFIGURATION](../CONFIGURATION.md)); `npm run tenshi config check` valida los colores y su contraste.

El catálogo (`tenshi/services/EmailServices/EmailCatalog.ts`) lista los correos. Cada uno tiene una categoría (`transactional` o `news`, ver arriba) y sus textos en `emailMessages.<language>.json` (`<id>Subject`, `<id>Title`, `<id>Message`, `<id>Button`...), en el idioma del usuario:

| Grupo | Correos (id) | Se envía cuando |
|---|---|---|
| Cuenta | `registerEmail`, `registerExistingEmail`, `recoverUserByEmail` | registro, un registro con un email que ya existe, reenvío de la confirmación |
| Cuenta | `welcomeEmail` | la cuenta se confirma (`EMAIL.WELCOME_EMAIL`, apagado por defecto) |
| Cuenta | `accountCreatedByAdminEmail` | un admin crea un usuario (`POST /user/add`, donde la contraseña es opcional): un enlace para elegir su propia contraseña, que dura lo mismo que el del registro (`JWT.REGISTER_TOKEN.EXPIRE`) y además confirma el correo |
| Contraseña | `forgotPasswordEmail`, `passwordChangedEmail` | olvidé mi contraseña; la contraseña cambió: la cambió la persona, con el enlace de «olvidé mi contraseña» o un admin |
| Email | `emailChangeConfirmEmail`, `emailChangeRequestedEmail`, `emailChangedEmail` | los tres pasos de `POST /me/email`; el último también cuando un admin cambia el correo, a la dirección que tenía la cuenta |
| Seguridad | `twoFactorEnabledEmail`, `twoFactorDisabledEmail` | 2FA activado y desactivado |
| Seguridad | `accountLockedEmail` | el intento fallido que llega a `SERVER.FAIL_LOGIN_MAX_NUMBER` |
| Seguridad | `newDeviceLoginEmail` | un inicio de sesión desde un dispositivo no visto antes: otra familia de navegador u otro sistema, no otra versión (`EMAIL.NEW_DEVICE_ALERT`, apagado por defecto) |
| Seguridad | `oauthLinkedEmail` | se vinculó un proveedor de inicio de sesión (Google, GitHub...) a una cuenta que ya existía; siempre activo |
| Seguridad | `recoveryCodesRegeneratedEmail` | para tu código: Tenshi aún no tiene una ruta que regenere los códigos |
| Privacidad | `accountDeletedEmail` | `DELETE /privacy/account` (a la dirección que tenía la cuenta) |
| Privacidad | `dataExportReadyEmail` | para tu código: la exportación de Tenshi es síncrona, un proyecto con exportación asíncrona lo envía |
| Organizaciones | `organizationInvitationEmail` | `POST /organization_invitation/add` y `POST /organization_invitation/:id/resend` (no con `send_email: false`: entonces la ruta solo responde el enlace) |
| Pagos | `paymentReceiptEmail` | un pago salió bien, con su PDF (`PAYMENTS.RECEIPTS.EMAIL`; [Pagos 3.2](payments.md#32-recibos-y-la-configuración-de-la-prueba)) |
| Notificaciones | `notificationEmail` | `sendEmailAndUserNotification` y `POST /email/send_email` (la plantilla por defecto) |
| Novedades | `newsEmail` | `POST /email/send_email_all_users`: con la baja con un clic |

Los correos de seguridad terminan con «si no fuiste tú» y qué hacer. Para enviar uno desde tu código: `sendTemplatedEmail("welcomeEmail", to, language, { userName })` (`tenshi/services/EmailServices/SendTemplatedEmail.ts`; nunca lanza error). Para agregar uno propio, `registerEmailDefinition({ id, group, category, link?, sample })` y sus textos en tus propios archivos `emailMessages`. `renderEmail(id, language, variables)` responde `{ subject, html, text, url, headers }` sin enviar.

**A dónde llevan los botones.** A tu front: `COMPANY.FRONT_END_HOST` más la ruta de `EMAIL.LINKS` (por defecto `/confirm/{token}`, `/reset-password/{token}`, `/confirm-email/{token}`, `/unsubscribe/{token}`, `/accept-invitation/{token}`). La página del front lee el token y llama la ruta del servidor: `GET /confirmation_register/:token`, `POST /reset_password/:token`, `GET /me/email/confirm/:token` y la baja. Esas rutas de confirmación responden JSON cuando la petición trae `Accept: application/json`; sin eso mantienen la respuesta de antes (una página con `SERVER.IS_DEBUGGING`, JSON si no; `GET /verify_forgot_password/:token` redirige, o responde `{ reset_url }` para JSON). Un proyecto sin front pone `EMAIL.LINKS.MODE: "backend"` y los enlaces son las rutas del servidor, como en 2.0.

**La vista previa.** `npm run tenshi email preview -- --out=./.tenshi/email-preview` escribe todos los correos con datos de ejemplo, en cada idioma, en claro y oscuro (HTML y texto plano), y un `index.html` que los lista, más los avisos de cobro (un plan activo, cambiado, cancelado, terminado, un reembolso...) en los cinco idiomas. No necesita base de datos ni red: ábrelo para aprobar el aspecto.

**Plantillas HTML propias.** Un proyecto puede seguir con su propio archivo HTML en `tenshi/templates/` (las rutas son `URL_FILES.TEMPLATES_PATH` y `URL_FILES.EMAIL_LANGUAGES_PATH`) y poner su nombre (sin `.html`) en `Notification.email_template`: `getEmailTemplate(name, language, variables)` (`tenshi/utils/htmlTemplateUtils.ts`) carga `emailMessages.<language>.json` (lo que falta sale del idioma por defecto y, si no, del inglés), rellena los marcadores `{{ key }}`, los de la empresa (`companyName`, `companyLogo`, `companyDomain`, `year`) y tus variables. Un nombre que es un id del catálogo usa el diseño de la marca. Para agregar un idioma, mira [Idiomas](i18n.md#agregar-un-idioma).

**Notificaciones y preferencias.** `sendEmailAndUserNotification` (`tenshi/builtin/notification/utils/NotificationUtils.ts`) es la función que debes llamar desde tu código:

1. busca la plantilla por código, en la versión del idioma de quien la recibe (mira [abajo](#una-notificación-en-varios-idiomas));
2. lee las **preferencias** del receptor (`notification_channels`, mira [Plataforma](platform.md)): los canales `email` e `in_app` que permite para ese código, con `"*"` para los demás;
3. cuando la plantilla tiene `required_send_email` y el usuario permite el correo, renderiza esa versión en el idioma de la persona ([cómo se elige](i18n.md#cómo-se-elige-el-idioma-de-una-persona)) y la envía;
4. cuando el usuario permite `in_app`, guarda la fila de `user_notifications`.

Importante: `POST /usernotification/add` solo **guarda** la fila; no envía el correo. El correo sale cuando tu código (o un suscriptor) llama a `sendEmailAndUserNotification`.

**Una notificación entre módulos: el mensaje de bienvenida.** Nadie llama al módulo de notificaciones durante el registro. El módulo auth publica `user.registered`, y `tenshi/builtin/notification/subscribers/WelcomeNotificationSubscriber.ts` reacciona en modo `async`: el registro responde sin esperar, y si el suscriptor falla, el registro no se ve afectado. La migración `SeedWelcomeNotification` crea la plantilla `WELCOME` (solo en la app, sin correo, `is_system`) en cada base, y `NotificationVersions` le agrega sus versiones en los otros cuatro idiomas cuando nadie la editó; edita sus textos con `PUT /notification/edit`. Si alguien borra la fila a mano, el suscriptor no hace nada.

**Rutas y permisos**

| Ruta | Permiso (módulo de rol) |
|---|---|
| `/notification/get`, `get_by_code`, `get_all`, `versions`, `add`, `edit`, `restore`, `delete`, `send_test` | `NOTIFICATION` (administrador) |
| `/usernotification/add` | `USER_NOTIFICATION` crear (administrador) |
| `/usernotification/get`, `get_all`, `is_read`, `delete` | `USER_NOTIFICATION` (administrador y cliente; un cliente solo alcanza sus propias filas) |
| `POST /email/send_email`, `/email/send_email_all_users` | `SEND_MAIL` (administrador) |

### Una notificación en varios idiomas

Escribe la notificación en tu idioma principal; si quieres, agrega otras versiones; cada persona recibe la suya. Nada se traduce solo: cada versión la escribes tú.

```bash
curl -X POST http://localhost:3000/notification/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "ORDER_SHIPPED", "language": "ja", "subject": "商品を発送しました", "email_message": "ご注文の商品を発送しました。" }'
```

El código ya existía en inglés, así que esto agrega su versión en japonés. Cuando tu código envía `ORDER_SHIPPED`:

| La persona lee | Recibe |
|---|---|
| Japonés | la versión en japonés |
| Portugués (no escribiste esa versión) | la versión del idioma por defecto (`SERVER.DEFAULT_LANGUAGE`) |
| Portugués, y la notificación solo existe en español | la de español: mejor que nada |

**¿Cuál elijo?** Una sola versión basta cuando tu gente comparte un idioma. Agrega otra cuando un grupo real de tus usuarios lo lee; escribe primero las que importan (un pago, un aviso de seguridad).

- **Lo que es de la notificación y no de una versión:** `type`, `required_send_email` y `email_template`. Cambiar uno en una versión lo cambia en todas. Los textos y el botón (`action_url`, `action_text`) son de cada versión.
- **La pantalla:** `GET /notification/versions?code=` lista todas las versiones, la más antigua primero; `GET /notification/get_by_code?code=&language=` da exactamente una; `PUT /notification/edit?id=` y `DELETE /notification/delete?id=` trabajan sobre una versión. Borrar la última versión borra la notificación (solo queda marcada como borrada). Escribir de nuevo una versión borrada recupera su fila.
- **Rechazos:** el mismo código e idioma dos veces es un `409` con `data: { reason: "version_exists", field: "language" }`; un idioma que no está activo es un `400` `invalid_language`.
- **Prueba una antes de que le llegue a alguien:** `POST /notification/send_test { code, language }` te envía esa versión a ti.
- Lo que la gente ya recibió no cambia: cada fila de la campana conserva los textos con los que se envió.

### Notificaciones para un front end

- **Tipos:** `type` debe ser uno de `NOTIFICATIONS.TYPES` (por defecto `GENERAL`, `SYSTEM`, `SECURITY`, `BILLING`); si no, `400` con `data: { reason: "invalid_type", field: "type" }`.
- **Código fijo:** una edición con otro `code` responde `400` `code_immutable`; el cuerpo de editar del contrato no trae `code`.
- **Notificaciones del sistema:** `is_system = 1` es solo lectura. `WELCOME` conserva al menos una versión: borrar la última responde `400` `system_notification`. Un aviso que Tenshi manda solo nunca se borra ni se agrega: su texto se edita y se restaura ([tu propio texto](#los-avisos-del-sistema-con-tu-propio-texto)).
- **Solo lo que puede salir:** cada versión trae `in_use`. `false`: el aviso es de un módulo o de una opción que está apagada (créditos, empresas, el dominio de un cliente), así que no le puede llegar a nadie, y la web no lo lista. Enciende el módulo y vuelve, con tu texto si lo escribiste. Una plantilla tuya siempre es `true`.
- **Lo que una pantalla mira de cada versión:** `customized` (`null`: una plantilla; `false`: el texto de Tenshi; `true`: el tuyo), `editable` y `variables`.
- **La campana:** `GET /usernotification/mine` (solo las de quien llama, las más nuevas primero, paginada, con `notification_message`, `action_url`, `action_text`, `type` e `is_read`), `GET /usernotification/unread_count`, `PUT /usernotification/mark_read?id=` y `PUT /usernotification/read_all`. Solo piden una sesión, sin permiso: todos tienen campana, con cualquier rol. El id de otro usuario da `404`.
- **Enviarme una de prueba:** `POST /notification/send_test { code, language? }` (permiso `NOTIFICATION` editar, límite `NOTIFICATIONS.TEST_RATE_LIMIT`) la envía a quien llama y responde `{ code, language, channels }`.
- **Listas para las pantallas:** `GET /app/capabilities` trae `notifications { types, email_templates, languages }`.

### Documentar los campos de una entidad

El documento OpenAPI toma la `description`, el `example`, el `enum` y `readOnly` de cada campo de **un solo lugar por entidad**: un `static apiDocs` en la clase, junto a sus columnas (mira `tenshi/entity/Notification.ts`).

```ts
static readonly apiDocs: EntityApiDocs = {
  fields: {
    code: { description: "Unique code of the thing.", example: "WELCOME" },
    type: { description: "Its category.", example: "GENERAL", enum: () => config.NOTIFICATIONS.TYPES }, // una lista o una función
  },
  editExcludes: ["code"],   // el cuerpo de editar (<Entidad>EditInput) no los trae: el front los muestra de solo lectura
};
```

Un campo sin docs recibe el ejemplo que inventa el esquema. Los ejemplos de los cuerpos de las operaciones salen de estos mismos valores. Corre `npm run contract` después de cambiarlos.


### ¿Qué avisos manda tu SaaS?

Esta es la lista completa, para que no olvides ninguno antes de abrir. Léela una vez con una sola pregunta en la cabeza: «cuando a mi cliente le pasa esto, ¿se entera?».

Cómo leer las tablas:

- **En la app** es la campana del front end. **Correo** es un email a la persona.
- **Quien paga** son los dueños y admins activos de la empresa. Cuando el plan es de una persona (una aplicación sin empresas), es esa persona.
- **Tu texto**: **sí** = lo reescribes en la pantalla de las notificaciones ([abajo](#los-avisos-del-sistema-con-tu-propio-texto)). **En archivos** = cambias los textos de `emailMessages.<language>.json`.
- **Ajuste** es la clave que mueve el aviso o lo apaga para todos. «Siempre» quiere decir que no hay ninguna.

**Cuenta y seguridad.** Solo por correo: la persona puede estar fuera de la aplicación, o puede que adentro esté alguien más.

| Cuándo | Quién lo recibe | Correo | En la app | Plantilla | Ajuste | Tu texto |
|---|---|---|---|---|---|---|
| alguien se registra, o pide otra vez la confirmación | la persona | sí | no | `registerEmail` | `AUTH.REQUIRE_EMAIL_CONFIRMATION` | en archivos |
| alguien se registra con un correo que ya tiene cuenta | el dueño de la cuenta | sí | no | `registerExistingEmail` | siempre | en archivos |
| la persona pide un enlace para abrir una cuenta bloqueada (`POST /auth/recover_user`) | la persona | sí | no | `recoverUserByEmail` | siempre | en archivos |
| la cuenta está lista | la persona | solo si la plantilla lo pide | sí | `WELCOME` | `NOTIFICATIONS.WELCOME_ENABLED` | sí |
| la persona confirma el correo por primera vez | la persona | sí | no | `welcomeEmail` | `EMAIL.WELCOME_EMAIL` (apagado) | en archivos |
| un admin crea la cuenta | la persona | sí | no | `accountCreatedByAdminEmail` | siempre | en archivos |
| olvidé mi contraseña | la persona | sí | no | `forgotPasswordEmail` | siempre | en archivos |
| la contraseña cambió: la cambió la persona, con el enlace de «olvidé mi contraseña» o un admin | la persona | sí | no | `passwordChangedEmail` | siempre | en archivos |
| la persona pide cambiar el correo | la dirección nueva (para confirmar) y la vieja (una advertencia) | sí | no | `emailChangeConfirmEmail`, `emailChangeRequestedEmail` | siempre | en archivos |
| el correo cambió: lo confirmó la persona o lo cambió un admin | la dirección **vieja** | sí | no | `emailChangedEmail` | siempre | en archivos |
| 2FA encendido o apagado | la persona | sí | no | `twoFactorEnabledEmail`, `twoFactorDisabledEmail` | siempre | en archivos |
| demasiadas contraseñas equivocadas: la cuenta queda bloqueada | la persona | sí | no | `accountLockedEmail` | `SERVER.FAIL_LOGIN_MAX_NUMBER` | en archivos |
| un inicio de sesión desde un dispositivo nuevo (nunca el primero) | la persona | sí | no | `newDeviceLoginEmail` | `EMAIL.NEW_DEVICE_ALERT` (apagado) | en archivos |
| se vinculó a la cuenta un proveedor de inicio de sesión (Google, GitHub...) | la persona | sí | no | `oauthLinkedEmail` | siempre | en archivos |
| la persona elimina la cuenta | la dirección que tenía | sí | no | `accountDeletedEmail` | siempre | en archivos |

**Empresas y accesos.** Solo con `TENANCY.MODE: "multi"`.

| Cuándo | Quién lo recibe | Correo | En la app | Código o plantilla | Ajuste | Tu texto |
|---|---|---|---|---|---|---|
| se envía o se reenvía una invitación | la dirección invitada | sí | no | `organizationInvitationEmail` | `send_email: false` en la petición | en archivos |
| agregaron a alguien sin invitación | esa persona | sí | sí | `ORGANIZATION_ACCESS_ADDED` | siempre | sí |
| alguien puso su acceso en pausa | esa persona | sí | sí | `ORGANIZATION_ACCESS_PAUSED` | siempre | sí |
| el acceso volvió (alguien lo devolvió, o el plan tiene lugar otra vez) | esa persona | sí | sí | `ORGANIZATION_ACCESS_BACK` | siempre | sí |
| alguien la sacó de la empresa | esa persona | sí | sí | `ORGANIZATION_ACCESS_REMOVED` | siempre | sí |
| la empresa tiene dueño nuevo, o una agencia entregó un espacio | el dueño nuevo | sí | sí | `ORGANIZATION_OWNER_NOW` | siempre | sí |
| la empresa pasó a manos de otra persona | el dueño anterior | sí | sí | `ORGANIZATION_OWNER_BEFORE` | siempre | sí |
| la empresa se va a cerrar, o se canceló el cierre | todos sus miembros activos | sí | sí | `ORGANIZATION_CLOSING_SCHEDULED`, `ORGANIZATION_CLOSING_CANCELED` | siempre | sí |
| la empresa cerró | todos sus miembros activos | sí | sí | `ORGANIZATION_CLOSED` | siempre | sí |
| la plataforma suspendió la empresa (con el motivo), o la volvió a abrir | sus dueños | sí | sí | `ORGANIZATION_SUSPENDED`, `ORGANIZATION_REACTIVATED` | siempre | sí |
| el dominio propio dejó de funcionar, o funciona otra vez | dueños y admins (un espacio de cliente sin gente propia: los de su agencia) | sí | sí | `CUSTOM_DOMAIN_FAILED`, `CUSTOM_DOMAIN_RECOVERED` | `TENANCY.CUSTOM_DOMAINS` | sí |
| en el plan nuevo no caben todos: algunos quedaron en pausa | quien paga | sí | sí | `PLAN_FIT_PAUSED` | siempre | sí |
| lo mismo, a cada persona que quedó en pausa | esa persona | sí | sí | `PLAN_FIT_MEMBER_PAUSED` | siempre | sí |

**Planes y pagos del cliente.** Los días se cuentan antes de la fecha.

| Cuándo | Quién lo recibe | Correo | En la app | Código o plantilla | Ajuste | Tu texto |
|---|---|---|---|---|---|---|
| la prueba gratis termina pronto | quien paga | sí | sí | `SUBSCRIPTION_TRIAL_ENDING` | `PLANS.TRIAL_NOTICE_DAYS` (3; `0` = apagado) | sí |
| un plan empieza, cambia, se cancela, se retoma o termina | quien paga | sí | sí | `SUBSCRIPTION_ACTIVATED`, `SUBSCRIPTION_CHANGED`, `SUBSCRIPTION_CANCELED`, `SUBSCRIPTION_RESUMED`, `SUBSCRIPTION_ENDED` | `NOTIFICATIONS.BILLING_UPDATES_ENABLED` | sí |
| el cliente paga a mano y se acerca el próximo pago | quien paga | sí | sí | `SUBSCRIPTION_RENEWAL_DUE` | `PLANS.RENEWAL_NOTICE_DAYS` (7, y el último día; `0` = apagado) | sí |
| un plan de 6 meses o más se va a cobrar solo | quien paga | sí | sí | `SUBSCRIPTION_RENEWS_SOON` | `PLANS.AUTO_RENEWAL_NOTICE_DAYS` (15; `0` = apagado) | sí |
| un plan pagado por adelantado termina y no se renueva | quien paga | sí | sí | `SUBSCRIPTION_ENDS_SOON` | `PLANS.EXPIRY_NOTICE_DAYS` (7; `0` = apagado) | sí |
| un cobro falló (en cada intento), o terminó sin pago un período que se paga a mano | quien paga | sí | sí | `SUBSCRIPTION_PAYMENT_FAILED` | `PLANS.RETRY_DAYS`, `PLANS.GRACE_DAYS` | sí |
| la tarjeta principal falló y pagó la de respaldo | quien paga | sí | sí | `PAYMENT_METHOD_BACKUP_CHARGED` | siempre | sí |
| un pago salió bien | quien pagó y el correo de facturación de la empresa, con el PDF | sí | no | `paymentReceiptEmail` | `PAYMENTS.RECEIPTS.EMAIL` | en archivos |
| se aprobó una transferencia | la persona que pagó y quien paga | solo cuando no sale un recibo por correo | sí | `TRANSFER_APPROVED` | siempre | sí |
| se rechazó una transferencia, con el motivo | la persona que pagó y quien paga | sí | sí | `TRANSFER_REJECTED` | siempre | sí |
| se devolvió dinero | quien paga | sí | sí | `PAYMENT_REFUNDED` | `NOTIFICATIONS.BILLING_UPDATES_ENABLED` | sí |

**Créditos de IA.** Más en [Créditos](credits.md).

| Cuándo | Quién lo recibe | Correo | En la app | Código | Ajuste | Tu texto |
|---|---|---|---|---|---|---|
| se acabaron los créditos de la **empresa**: una vez, hasta que entren más. Sin empresas no hay aviso: la persona lo ve en la pantalla | quien paga (la persona que los estaba usando lo ve en la pantalla) | sí | sí | `CREDITS_EXHAUSTED` | siempre | sí |
| ya se usó la mayor parte de los créditos: una vez, hasta que vuelva a haber suficientes | quien paga | sí | sí | `CREDITS_LOW` | `CREDITS.LOW_NOTICE_PERCENT` (80; `0` = apagado) | sí |
| los créditos **comprados** vencen pronto: una vez por paquete | quien paga | sí | sí | `CREDITS_EXPIRING` | `CREDITS.EXPIRY_NOTICE_DAYS` (30; `0` = apagado) | sí |
| alguien llegó al límite que puso su empresa | esa persona (el límite de toda la empresa: también quien paga) | sí | sí | `CREDITS_CAP_REACHED` | `CREDITS.CAPS.ENABLED` | sí |
| falló la compra automática de créditos | quien la encendió y quien paga | sí | sí | `CREDITS_AUTO_PAY_FAILED` | `CREDITS.AUTO_TOP_UP.ENABLED`, `CREDITS.OVERAGE.ENABLED` | sí |

**Tú y la gente de tu plataforma.** Nunca un cliente.

| Cuándo | Quién lo recibe | Correo | En la app | Código | Ajuste | Tu texto |
|---|---|---|---|---|---|---|
| un cliente subió el comprobante de una transferencia (solo el primero de cada pago) | súper admins y los roles de plataforma con `payment.update` | sí | sí | `TRANSFER_TO_REVIEW` | siempre | sí |
| un pago necesita a una persona: un monto equivocado, una devolución que el proveedor no aceptó... | la misma gente | sí | sí | `PAYMENT_NEEDS_ATTENTION` | siempre | sí |
| se apagó un modelo de la IA porque su precio ya no deja tu margen | súper admins | sí | sí | `AI_MODEL_BLOCKED` | `AI.MARGIN.MIN_PERCENT` | sí |
| el proveedor de IA te rechaza: la clave está mal, o tu cuenta con él no tiene saldo | súper admins, una vez al día | sí | sí | `AI_PROVIDER_REFUSED` | siempre | sí |

**Tareas programadas e IA.** Más en [Programados](schedules.md).

| Cuándo | Quién lo recibe | Correo | En la app | Código | Ajuste | Tu texto |
|---|---|---|---|---|---|---|
| una tarea programada terminó, espera una aprobación o falló | la persona que la creó | solo si lo pidió en esa tarea | sí | `SCHEDULE_DONE`, `SCHEDULE_WAITING`, `SCHEDULE_FAILED` | la persona, en cada tarea | sí |
| alguien compartió con ella una conversación de la IA | cada persona agregada por su nombre; nadie cuando es para toda la empresa | sí | sí | `AI_CONVERSATION_SHARED` | la persona, en sus avisos | sí |
| una tarea programada se apagó después de fallar varias veces seguidas | la persona que la creó | solo si lo pidió | sí | `SCHEDULE_OFF` | `SCHEDULES.MAX_FAILURES` (3) | sí |

**Los correos que envías tú** no están en las tablas: `newsEmail` (tus novedades, el único con enlace de baja), `notificationEmail` (un mensaje desde tu pantalla o tu código), y dos que esperan código tuyo: `recoveryCodesRegeneratedEmail` y `dataExportReadyEmail`.

**¿Una persona puede apagar alguno?** Sí, por **tema** y canal. `GET /me/notices` responde los temas que le pueden llegar a esa persona, con sus nombres en su idioma, y `PUT /me/notices` con `{ "topics": { "payments": { "email": false } } }` detiene los correos de pagos. `fixed: true` es un canal que nadie puede apagar: todo lo que es de dinero, de accesos o de la plataforma se queda siempre en la campana.

| Tema | Qué tiene | Fijo |
|---|---|---|
| `security` | los correos de cuenta y seguridad | correo |
| `payments`, `plan` | quien paga: cobros, transferencias, reembolsos; la vida del plan | la campana |
| `credits` | los créditos de IA que se acaban, vencen o llegan a un tope | la campana |
| `companies` | acceso dado, en pausa o quitado; una empresa que cierra o cambia de dueño; su dominio | la campana |
| `schedules` | las tareas programadas de la persona | nada |
| `platform_payments`, `platform_ai` | la gente de la plataforma: un comprobante por revisar, un modelo que se apagó | la campana |
| `leads` | la gente de la plataforma: alguien pidió una demostración o entró a la lista de espera (con el módulo [`leads`](leads.md)) | nada |
| `messages` | `WELCOME`, tus propias notificaciones y todo código sin tema | nada |

Un código se puede apartar con `PUT /me/preferences`: `{ "notification_channels": { "SUBSCRIPTION_CHANGED": [] } }` detiene solo el correo de ese. El orden es el código, su tema (`"topic.plan"`) y `"*"`, «todos los demás». **Tu propio tema**, para que los avisos de tu módulo no se escondan entre los mensajes: `declareNoticeTopic({ key: "orders", codes: ["ORDER_SHIPPED"], channels: ["email", "in_app"], fixed: [], audience: "everyone", texts: { en: { name: "Orders", description: "When an order ships." } } })` (`tenshi/preferences/NoticeTopics.ts`), cuando el módulo carga.

Nadie puede apagar los correos de **cuenta y seguridad**, la invitación, el recibo y `ORGANIZATION_OWNER_BEFORE` (tu empresa pasó a otra persona). Un aviso tuyo puede hacer lo mismo con `always: true`. La razón: si alguien entra a una cuenta, lo primero que hace es callar las advertencias. Es lo que hacen los bancos y los servicios grandes. Lo único que los detiene es una dirección que rebotó, porque escribirle otra vez daña la reputación de tu dominio.

**Qué no se avisa, y por qué.** Un aviso que nadie necesita le enseña a la gente a ignorar el que importa.

| Qué | Dónde se ve |
|---|---|
| el resultado de algo que la persona acaba de hacer (compró créditos, cambió un nombre, se salió de una empresa) | en la pantalla, en ese momento |
| un plan mensual que se renovó | ya lo dice el recibo del pago |
| los créditos del plan que se renuevan cada mes | en la pantalla de uso; antes de vencer solo se avisan los comprados |
| un trabajo en segundo plano que falló del todo | `GET /jobs?status=dead` y el log ([Cola y trabajos](queue-and-jobs.md)) |
| una disputa (un cliente le pidió al banco que le devuelva el dinero) | el panel y los correos de tu proveedor de pagos: déjalos encendidos |

**Queda para después**, para que lo sepas desde hoy: una tarjeta guardada que está por vencer (los métodos de pago ya responden `expires_soon`), el aviso de inicio de sesión desde un dispositivo nuevo encendido de fábrica, un [webhook](webhooks.md) que falla una y otra vez (sus entregas están en `GET /webhooks/endpoints/:id/deliveries`), una visita de soporte a una empresa (su dueño la ve en `GET /organization/support_visits`), los créditos al 80 % y un rol que cambió dentro de una empresa.

**¿Cómo agrego mi propio aviso?** En tres pasos, por ejemplo «tu pedido va en camino»:

1. Publica un evento en tu módulo cuando pase, y suscríbete a él ([Eventos y la cola](../ARCHITECTURE.md#6-eventos-y-la-cola)).
2. En el suscriptor, arma el `SystemNotice` y llama a `noticeUsers(userIds, notice)` ([Avisos del sistema](#31-avisos-del-sistema)).
3. Llama a `declareSystemNotice("ORDER_SHIPPED", ...)` cuando el módulo se carga, para que el dueño pueda reescribir su texto (el ejemplo está en [la parte que sigue](#los-avisos-del-sistema-con-tu-propio-texto)).

Antes de agregarlo, hazte las tres preguntas de esta lista: ¿la persona tiene que hacer algo, o pierde algo si no se entera? ¿Está fuera de la aplicación cuando pasa? ¿Ya lo dice otro aviso? «Sí, sí, no» es un buen aviso.

### 3.1 Avisos del sistema

Un módulo que tiene que avisarle algo a la gente llama a `noticeUsers(userIds, notice)` (`tenshi/builtin/notification/utils/SystemNotice.ts`). Un `SystemNotice` tiene un `code`, un `type` y los textos en los cinco idiomas, armados con `inEveryLanguage(language => ...)` desde `tenshi/data/json/i18n/notices.<language>.json` ([Idiomas](i18n.md)). Hay una fila de `notifications` por aviso y por idioma activo, creada en cada arranque (`is_system = 1`, para que nadie la borre), y el dueño del SaaS puede reescribirla ([abajo](#los-avisos-del-sistema-con-tu-propio-texto)). Cada persona recibe el aviso en su idioma, solo por los canales que no apagó (`in_app`, `email`), y el correo usa `notificationEmail`. `email: false` deja un aviso solo en la aplicación, y `attachments` manda archivos con su correo (los [programados](schedules.md) usan los dos). Nunca lanza error: un aviso que falla queda en el log y el trabajo que lo causó sigue. Cada código, quién lo recibe y el ajuste que lo mueve están en [la lista de arriba](#qué-avisos-manda-tu-saas); los de cobro se explican en [billing 3.11](billing.md#311-planes-de-cortesía-y-los-correos-de-cobro). Los suscriptores viven en `tenshi/builtin/notification/subscribers/`.

### Los avisos del sistema con tu propio texto

Tenshi escribe «Tu plan Pro está activo». Tú quieres «¡Bienvenida a bordo! Pro es tuyo». Abre la notificación, cambia el texto y guarda. Desde ahí eso es lo que recibe la gente, con sus datos puestos. Es lo que hace Shopify con los avisos de sus pedidos: un buen texto desde el primer día, y el tuyo cuando quieras.

```bash
curl -X PUT "http://localhost:3000/notification/edit?id=32" ... \
  -d '{ "subject": "¡Listo! {plan} es tuyo", "email_message": "Gracias por confiar en nosotros. {details}" }'
```

Un cliente (español, plan Pro) recibe: *«¡Listo! Pro es tuyo»* y *«Gracias por confiar en nosotros. Tu plan Pro está activo desde hoy. Tu próximo pago, USD 7.00, es el 10 de enero de 2027. Puedes ver o cambiar tu plan en tu página de facturación.»* Un cliente que lee en japonés sigue con el texto de Tenshi en japonés: solo cambiaste el de español.

**Las variables.** `{plan}` se cambia por el plan de cada persona, en su idioma. Cada versión responde las que puede llevar, con un ejemplo, así el editor las muestra como botones:

```json
{ "code": "SUBSCRIPTION_ACTIVATED", "language": "es", "customized": false, "editable": true,
  "subject": "{title}", "email_message": "{details}", "notification_message": "{short}",
  "variables": [
    { "name": "plan", "example": "Pro" },
    { "name": "title", "example": "Tu plan Pro está activo" },
    { "name": "details", "example": "Tu plan Pro está activo desde hoy. Tu próximo pago, ..." },
    { "name": "short", "example": "Tu plan Pro está activo. Próximo pago: ..." } ] }
```

`{title}`, `{details}` y `{short}` están en todos los avisos: son **el texto completo de Tenshi para lo que pasó**. Un cambio de plan puede ser una subida hoy o una bajada al final del mes; con `{details}` tu texto sigue siendo cierto en los dos casos. Por eso algunos avisos empiezan como `{title}` y `{details}`: escribe alrededor de ellos.

| Lo que haces | Lo que pasa |
|---|---|
| Nada | La gente recibe el texto de Tenshi. Un texto mejorado de una versión nueva llega solo |
| Guardar el formulario sin cambios | Nada: sigue siendo el texto de Tenshi |
| Cambiar el asunto, el mensaje o el texto corto | `customized: true`: sale el tuyo en ese idioma, y ninguna versión nueva de Tenshi lo toca |
| Escribir una variable que el aviso no tiene | `400` por campo, con las válidas (`unknown_variable`, `allowed`) |
| Cambiar el tipo, el botón o la plantilla | `400` `not_editable`: los decide el código, así que el cambio no haría nada |
| `POST /notification/restore?id=` | Vuelve el texto de Tenshi en ese idioma |
| `POST /notification/send_test { code, language }` | El aviso con datos de ejemplo y el texto de hoy, para ti |
| Borrarlo | `400` `system_notification`: restáuralo. Para apagar los de facturación, `NOTIFICATIONS.BILLING_UPDATES_ENABLED`; además cada persona apaga lo que no quiere |

**¿Cuál elijo: `{details}` o mis propias palabras?** Deja `{details}` cuando el aviso habla de dinero o de fechas: Tenshi ya dice el monto y el día correctos en cada caso. Escríbelo todo tú cuando el aviso siempre dice lo mismo, por ejemplo «tu dominio ya funciona otra vez».

**Un aviso de tu propio módulo.** `noticeUsers` lo manda como lo escribió tu código. Para que el dueño también pueda reescribirlo, decláralo una vez con datos de ejemplo, cuando el módulo se carga:

```ts
import { declareSystemNotice } from "@TenshiJS/builtin/notification/utils/NoticeTexts";

declareSystemNotice("ORDER_SHIPPED", () => orderShippedNotice({ order: "1042", date: new Date("2027-01-10") }));
```

Sus variables son las de `NoticeText.variables` (`variables: { order }`). Sin esta línea la API responde `editable: false` y rechaza la edición: una pantalla nunca deja cambiar un texto que nadie leería. `WELCOME` no es un aviso del sistema: es una plantilla de la lista de arriba, y siempre salió con el texto de su fila.

| Archivo | Qué mirar |
|---|---|
| `test/unit/SystemNoticeTexts.test.ts` | las variables de cada aviso, iguales en los cinco idiomas; cuál texto sale |
| `test/e2e/SystemNoticeTexts.e2e.test.ts` | editado en español y no en japonés, una variable equivocada, la prueba, la restauración y un arranque que nunca escribe sobre tu texto |

**El botón de un aviso del sistema.** El botón del correo también está en la campana: `action_url` y `action_text` de `GET /usernotification/mine`. Cuando la página es de tu front end, `action_url` es solo su ruta (`/billing`, `/billing/plans`, `/credits`, `/account/companies`, `/org/brand`, `/platform/payments/{id}`), así la persona sigue en el dominio donde está. Una persona puede estar en varias empresas, así que el botón de un aviso sobre una de ellas (su plan, sus pagos, sus créditos, su dominio) pasa por `/open?company=<id>&to=/billing`: el front end cambia primero a esa empresa y después abre la página. Sin eso, el dueño de dos empresas abriría el plan de la que no es. El botón se guarda en el `payload` de cada notificación, en el idioma de la persona; el de una plantilla (una notificación que escribiste tú) le gana.

Las rutas de invitaciones **ahora sí envían el correo** (`organizationInvitationEmail`): `POST /organization_invitation/add` y `.../:id/resend` aceptan `send_email` (por defecto `true`; `false` solo devuelve el enlace).

**El nombre del remitente de una empresa.** Con `TENANCY.ORG_BRANDING` encendido, el correo de invitación nombra a la empresa con su nombre para mostrar, y cuando la empresa tiene el nivel `white_label` el correo además llega de ese nombre: `sendAccountEmail` y `sendTemplatedEmail` reciben un `fromName` opcional, que pasa por la misma limpieza de cualquier nombre de remitente (se quitan saltos de línea, comillas y paréntesis angulares). La **dirección** nunca cambia: es la de `EMAIL.EMAIL_FROM`, porque enviar desde una dirección que la app no controla falla en SPF y DKIM. Solo las invitaciones lo usan; los recibos, los correos de seguridad y los avisos de la plataforma conservan el nombre de la plataforma. Mira [Multi-tenant 3.6](multi-tenant.md#36-marca-y-marca-blanca).

### 3.2 La pantalla de Email y los anuncios

El super admin tiene una pantalla de **Email** en la web. Todo lo que usa necesita `send_mail.create`, un permiso de la plataforma: el dueño o el admin de una empresa nunca lo tiene, así que nunca ve si el email de la plataforma funciona ni sus anuncios.

| Ruta | Qué hace |
|---|---|
| `GET /email/settings` | Si el email funciona, en palabras: `state` es `connected` (un proveedor con sus ajustes), `not_configured` (al proveedor le falta un host o una clave: no sale nada), `log` (no sale nada a propósito) u `outbox` (se guarda en una carpeta, solo en desarrollo). También dice el remitente, si los emails van por la cola, si se siguen los rebotes, lo que este proceso envió y falló desde que arrancó, cuántas personas reciben hoy las novedades (`people.subscribed`) y cuántas direcciones no (dadas de baja, rebotadas, que se quejaron). `newsletter` y `announcement_consent` dicen si solo le llegan a quien dijo que sí. Nunca un secreto. |
| `POST /email/test` | Envía un email de prueba **ya** (no por la cola) a la dirección de quien lo pide, en su idioma. `sent: false` significa que el proveedor lo rechazó; el log del servidor dice por qué. |
| `GET /email/announcements` | Los anuncios enviados, lo más nuevo primero: asunto, idiomas, a quién, estado (`queued`, `sending`, `sent`, `failed`), cuántas personas y a cuántas les llegó. |
| `GET /email/announcements/audiences` | A quién puede ir un anuncio: `everyone`, `plans` (con el módulo billing) y `companies` (con empresas). Lista los planes con sus nombres y busca empresas por nombre (`?company=`). |
| `POST /email/announcements/preview` | No cambia nada. Dice cuántas personas lo reciben, cuántas quedan fuera y por qué, cuántas reciben cada idioma, y el email de cada idioma tal como se verá. |
| `POST /email/announcements/send` | Lo guarda y lo pasa a la cola (trabajo `email.announcement`, cola `email`; al instante cuando el módulo queue está apagado). Queda en la auditoría como `email.announcement_sent`. `409 { reason: "no_recipients" }` cuando no le llegaría a nadie. |

**Un ejemplo.** Un SaaS de gestión de proyectos estrena un reporte nuevo. El super admin escribe «What is new this month» en inglés y «Novedades del mes» en español, elige a la gente del plan Pro y ve en la vista previa: 135 personas en el plan, 120 lo reciben (80 en inglés, 40 en español), 15 quedan fuera porque se dieron de baja de las novedades. Lo envía; la lista dice «Enviando» y luego «Enviado: 120 de 120».

**A quién le llega un anuncio.** Un anuncio es una **novedad**, nunca un email transaccional, así que sigue las reglas de [Estado de entrega, novedades y baja](#estado-de-entrega-novedades-y-baja):

- solo cuentas activas con el email confirmado;
- nunca a quien se dio de baja de las novedades, ni a una dirección que rebotó o se quejó (`users.email_status` debe ser `ok`);
- con [el boletín](#33-el-boletín-novedades-solo-para-quien-dice-que-sí) encendido, solo a quien dijo que sí y no lo retiró (tabla `consents`). Apagado (lo normal): a todos los que no se dieron de baja. `EMAIL.ANNOUNCEMENT_CONSENT` nombra otro consentimiento tuyo; puesto solo, no le pregunta a nadie;
- cada persona lo lee en su idioma; si ese idioma no tiene texto, en el idioma por defecto; si no, en el primero escrito;
- cada email lleva el enlace para darse de baja con un clic.

La audiencia se vuelve a leer cuando corre el trabajo: quien se dio de baja después de la vista previa queda fuera. El trabajo envía en tandas de 200 personas ordenadas por id y guarda hasta dónde llegó después de cada tanda, así un reintento de la cola sigue desde ahí y nadie lo recibe dos veces. El trabajo lleva solo el id del anuncio; los textos quedan en la tabla `email_announcements`.

**¿Así lo hacen los SaaS reales?** Sí, en pequeño: Intercom, Mailchimp y Customer.io separan las «novedades del producto» de los emails transaccionales, muestran el tamaño de la audiencia antes de enviar y respetan la baja. Tenshi no intenta ser una herramienta de marketing: sin campañas, sin pruebas A/B, sin aperturas. Para eso, conecta una de esas herramientas.

### 3.3 El boletín: novedades solo para quien dice que sí

Una sola opción lo enciende todo:

```bash
npm run tenshi config set -- EMAIL.NEWSLETTER.ENABLED=true
```

| | Apagado (lo normal) | Encendido |
|---|---|---|
| El registro | No pregunta nada | La casilla «Quiero recibir novedades y ofertas por correo», aparte de los términos, nunca marcada y nunca obligatoria |
| Quien entró con Google o ya tenía cuenta | Recibe las novedades hasta que se da de baja | La web le pregunta **una sola vez**, y no recibe nada hasta que dice que sí |
| A quién le llega un anuncio | A todos los que no se dieron de baja | Solo a quien dijo que sí |
| La prueba del sí | Ninguna | Una fila de `consents` (`marketing`) con la versión de la frase, la fecha y la IP |

**¿Cuál elijo?** Encendido, si tienes clientes en la Unión Europea, el Reino Unido, Brasil o Canadá, o no sabes de dónde van a llegar: ahí la ley pide un sí explícito antes de un correo comercial, y una casilla ya marcada no cuenta. Apagado, para una herramienta interna, o si solo escribes sobre el propio servicio. El sí explícito con su prueba es **estándar de la industria**: Stripe, Shopify y Mailchimp guardan esas mismas tres cosas. Esto no es asesoría legal.

**Un ejemplo.** Un SaaS de cursos de panadería lo enciende con 400 cuentas. Ese día no hay nadie suscrito. Una persona nueva marca la casilla; alguien que ya enseñaba ahí ve una línea, «¿Quieres recibir nuestras novedades y ofertas por correo?», y dice que sí; otra persona dice que no y nadie le vuelve a preguntar. Antes de escribir, el super admin lee en la pantalla de Email «Hoy 152 personas reciben tus anuncios», y el anuncio sale para esas 152.

**Un solo estado, cuatro lugares.** La casilla del registro, el interruptor «Novedades» de Preferencias, el consentimiento en Privacidad y el botón de cada correo cambian lo mismo, en una sola transacción (`changeNews` de `tenshi/services/EmailServices/Newsletter.ts`): el consentimiento y `users.email_status`. Así ninguna pantalla dice que sí mientras otra dice que no. Una persona recibe las novedades cuando **las dos cosas** dicen que sí: un consentimiento que no se retiró y una dirección en `ok`.

| Lo que pregunta un front | Dónde |
|---|---|
| ¿Muestro la casilla? | `newsletter` de `GET /app/capabilities` |
| La respuesta de la casilla | `news_emails: true` o `false` en `POST /auth/register`. Sin el campo, la cuenta queda como no preguntada. Otro valor: `400` con `data: { "field": "news_emails" }`, y no se crea nada |
| ¿Le pregunto a esta persona? | `newsletter` de `GET /me/context`: `{ subscribed, answered }`. Pregunta cuando `answered` es `false`. `null` con el boletín apagado, y para el super admin |
| La respuesta, ahora o después | `PUT /me/profile { "news_emails": true }` |
| Cuántas personas hay suscritas | `people.subscribed` de `GET /email/settings` |

**Cosas que conviene saber:**

- **La versión la pone el servidor**, nunca el navegador: la de `EMAIL.NEWSLETTER.CONSENT_VERSION`. Cámbiala cuando cambies la frase. Quien dijo que sí a la frase anterior sigue suscrito, con la versión que aceptó.
- **Marcar un correo como spam retira el sí**, y esa dirección no se puede volver a suscribir.
- Un correo `news` que envía tu código pasa por la misma revisión: `EmailService` lo detiene si la cuenta no dijo que sí, y el log dice `without consent`.
- **Apagarlo después** no borra nada: quien se dio de baja sigue fuera y todos los demás vuelven a recibir las novedades, también quien nunca contestó. Piénsalo dos veces.
- Los correos transaccionales (una contraseña, un recibo, un aviso) nunca dependen de esto.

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
| `test/e2e/Languages.e2e.test.ts` | `describe('a notification template with versions')`: una versión por idioma, quién recibe cuál, editar, probar y borrar. |
| `test/unit/NotificationUtils.test.ts` | `respects the channels the user chose for each kind of notification (and "*" for the others)`; `uses the language of the preferences over the one of the account`; `does not send anything when the user does not exist or the notification has no email`. |
| `test/e2e/ModulesReview.e2e.test.ts` | `email: send_email and send_email_all_users (filters by real columns, only active users); a CUSTOMER gets 403`; `notification: the admin manages them (an edit keeps the fields not sent); a CUSTOMER gets 403`. |
| `test/e2e/ImportantNotices.e2e.test.ts` | la contraseña cambiada con el enlace o por un admin, un plan que termina o se renueva, créditos que vencen, un pago que necesita a una persona y un proveedor de IA que rechaza: cada uno avisado una vez, en la app y por correo. |
| `test/e2e/ImportantNoticesMulti.e2e.test.ts` | con empresas: cada cambio del acceso de un miembro, avisado solo a él; los créditos que se acabaron, avisados a quien paga; el dueño nuevo y el anterior; quien se va por su cuenta no recibe nada. |
| `test/unit/ImportantNotices.test.ts` | los textos de estos avisos y sus botones, en los cinco idiomas. |
| `test/e2e/AuditPrivacy.e2e.test.ts` | `user.registered: the notification module sends the welcome notification by itself (async subscriber)`. |
| `test/e2e/EmailOperations.e2e.test.ts` | `a client reads none of the screens of the platform`; `the super admin sees whether email works, in words and numbers, never a secret`; `the test email goes to the address of who asks, now`; `the preview counts who gets an announcement, leaves out who unsubscribed and shows each language`; `with EMAIL.ANNOUNCEMENT_CONSENT only who gave that consent counts`. |
| `test/e2e/EmailOperationsMulti.e2e.test.ts` | `REQUIRED: the owner of a company reads nothing of the platform, nor of another company`; `an announcement to company A reaches its people in their language through the queue, never company B`. |
| `test/unit/EmailOperations.test.ts` | `announcements: what a body may say` (los textos, la audiencia, el idioma de cada persona). |
| `test/e2e/Newsletter.e2e.test.ts` | `the box left alone subscribes nobody, and nobody asks again`; `the switch, the page of privacy and the link of an email leave the same state`; `an announcement goes only to who said yes, and the Email screen says how many they are`; `with the setting off everything is as before: no question, and the news go to who did not unsubscribe`. |
| `test/unit/NewsConsent.test.ts` | `says what makes it impossible: a consent that does not exist, one that is obligatory, no version`. |
| `test/unit/NoticesInUse.test.ts` | `without companies, credits nor domains, their notices are out; the ones of the plan and of the project stay`. |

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
**Anterior:** [Privacidad: exportar y borrar](privacy.md) · **Siguiente:** [Idiomas (i18n)](i18n.md) · **Índice:** [Índice de la documentación](../README.md)
