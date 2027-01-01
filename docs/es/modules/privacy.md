# Privacidad: exportar y borrar

> **Módulos cubiertos:** `privacy`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 11 min
> English: [original](../../en/modules/privacy.md)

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

El módulo de privacidad le permite a cada usuario gestionar sus propios datos personales: dar y revocar **consentimientos**, **exportar** todo lo que la app guarda sobre él y **borrar** su cuenta.

Los datos de un usuario están repartidos en muchos módulos. Por eso cada módulo registra un pequeño **privacy handler** (manejador de privacidad) que sabe cómo exportar y borrar sus propias tablas. Esto ayuda con leyes como la Ley 8968 de Costa Rica o el GDPR (derecho de acceso y derecho al olvido); no garantiza el cumplimiento por sí solo.

## 2. Un ejemplo pequeño y completo

Un usuario acepta correos de marketing, cambia de opinión, descarga sus datos y luego borra la cuenta. Todas estas rutas usan el JWT del usuario; no hay módulo de roles, porque cada usuario solo llega a sus propios datos.

**Paso 1, da un consentimiento.** Los tipos permitidos son los de `PRIVACY.CONSENT_TYPES` (`terms`, `privacy`, `marketing` por defecto).

```bash
curl -X POST http://localhost:3000/privacy/consents \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "type": "marketing", "version": "2026-01" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "type": "marketing",
    "version": "2026-01",
    "granted_at": "2026-11-30T00:08:38.000Z",
    "revoked_at": null,
    "active": true
  },
  "info": "Consent saved"
}
```

| Campo | Significado |
|---|---|
| `type`, `version` | Qué se aceptó y qué versión del texto. |
| `granted_at` | Cuándo se dio. |
| `revoked_at` | `null` mientras está activo. |
| `active` | `true` cuando no se ha revocado. |

**Paso 2, revócalo.** El historial se conserva: la fila recibe `revoked_at`, no se borra.

```bash
curl -X DELETE http://localhost:3000/privacy/consents/marketing \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "type": "marketing", "revoked": 1 },
  "info": "Consent revoked"
}
```

`revoked` es cuántos consentimientos activos de ese tipo se cerraron.

**Paso 3, exporta los datos.** La respuesta es una descarga JSON (`Content-Disposition: attachment; filename="personal-data-<date>.json"`, `Cache-Control: private, no-store`). Aquí está recortada a tres de sus secciones; la real tiene una sección por cada handler.

```bash
curl http://localhost:3000/privacy/export \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "generated_at": "2026-11-30T00:08:38.869Z",
    "user_id": "01e5c477-744e-4fee-89c0-c821ee8c4002",
    "sections": {
      "profile": {
        "id": "01e5c477-744e-4fee-89c0-c821ee8c4002",
        "first_name": "Example",
        "last_name": "Example",
        "email": "owner@example.com",
        "role_code": "CUSTOMER",
        "language": "en",
        "account_status": "active",
        "two_factor_enabled": 0,
        "has_password": 1
      },
      "consents": [
        {
          "type": "marketing",
          "version": "2026-01",
          "granted_at": "2026-11-30T00:08:38.000Z",
          "revoked_at": "2026-11-30T00:08:38.000Z",
          "ip_address": "127.0.0.1"
        }
      ],
      "notifications": {
        "received": [
          {
            "id": 183,
            "subject": "Your order shipped",
            "email_message": "Your order is on its way",
            "is_read": false,
            "created_date": "2026-11-30T00:08:37.000Z"
          }
        ],
        "sent": []
      }
    }
  },
  "info": "Your personal data"
}
```

Las otras secciones de esa respuesta real fueron: `login_methods`, `sessions`, `organizations`, `login_history`, `documents`, `webhooks`, `preferences`, `billing`, `receipts`, `credits`, `vector`, `semantic_notes`, `ai`, `rag`, `uploads` y `mcp`. La sección `profile` tiene más columnas de las que se muestran (teléfono, dirección, fecha de nacimiento...), todas `null` aquí. Nunca contiene el hash de la contraseña, los tokens de los enlaces enviados por correo ni el secreto del 2FA.

**Paso 4, borra la cuenta.** Primero con una contraseña incorrecta: no pasa nada.

```bash
curl -X DELETE http://localhost:3000/privacy/account \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "password": "not-my-password" }'
```

```json
{
  "status": { "id": 4, "message": "Unauthorized", "http_code": 401 },
  "data": null,
  "info": "Confirm it is you: send your password, or the code of your authenticator app when two-factor authentication is on"
}
```

Ahora con la contraseña correcta:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": null,
  "info": "The account was closed and its personal data erased"
}
```

Después de esto, la fila de `users` sigue ahí (otras tablas apuntan a ella) pero anonimizada: `first_name` es `Deleted`, `last_name` es `User`, el email es `deleted-<random>@deleted.invalid`, `account_status` es `closed`, y el token de la petición deja de funcionar de inmediato.

Cuando un usuario se registra, los consentimientos viajan en la misma petición y se guardan en la misma transacción que la cuenta: `POST /auth/register` con `"consents": [{ "type": "terms", "version": "2026-01" }, { "type": "privacy", "version": "2026-01" }]`. Un tipo desconocido es un 400 y no se crea nada.

El consentimiento de las novedades es distinto: nunca es obligatorio y su versión la pone el servidor. Con `EMAIL.NEWSLETTER.ENABLED` el registro envía `news_emails: true` o `false`, y dar o retirar `marketing` aquí también cambia el interruptor de las novedades, para que todas las pantallas digan lo mismo ([El boletín](notifications-and-email.md#33-el-boletín-novedades-solo-para-quien-dice-que-sí)).

## 3. Cómo funciona por dentro

**Rutas** (`tenshi/builtin/privacy/routers/PrivacyRoutes.ts`):

| Ruta | Qué hace |
|---|---|
| `GET /privacy/consents` | El historial de los consentimientos del usuario. |
| `POST /privacy/consents` | `{ type, version }`: da uno. Darlo dos veces agrega una sola fila (el historial no se duplica). |
| `DELETE /privacy/consents/:type` | Revoca los consentimientos activos de ese tipo. |
| `GET /privacy/export` | Todos los datos personales, como una descarga JSON. |
| `DELETE /privacy/account` | `{ password }` o `{ code }`: anonimiza y borra la cuenta. |

**Configuración** (ver [CONFIGURATION](../CONFIGURATION.md)):

| Llave | Por defecto | Significado |
|---|---|---|
| `PRIVACY.CONSENT_TYPES` | `["terms", "privacy", "marketing"]` | Los tipos de consentimiento que acepta la API. |
| `PRIVACY.REAUTH_MAX_AGE_SECONDS` | `300` | Para una cuenta solo social (sin contraseña): qué tan reciente debe ser el login para borrar la cuenta. |

**El privacy handler.** Un módulo que guarda datos personales declara uno en `defineModule`:

```ts
// tenshi/builtin/log/privacy/LogPrivacy.ts (los logs se conservan, pero anonimizados)
export const logPrivacyHandler: PrivacyHandler = {
    name: "login_history",                         // también es el nombre de la sección en la exportación
    async export({ userId, manager }) {
        return manager.query("SELECT created_date, message, ip_address FROM logs WHERE user_id = ? AND action = 'LoginTracking' ...", [userId]);
    },
    async erase({ userId, manager, anonymousId }) {
        await manager.query("UPDATE logs SET user_id = ?, ip_address = NULL WHERE user_id = ?", [anonymousId, userId]);
    },
};
// en el módulo:  privacy: [logPrivacyHandler]

// Una tabla cuyas filas son de una persona (user_id) no necesita handler: se exporta y se borra con la cuenta.
// Su clave primaria puede ser cualquiera: una columna id, el mismo user_id o varias columnas
// en el módulo:  personalEntities: [Habit]
```

El registro (`tenshi/privacy/PrivacyRegistry.ts`) reúne los handlers de los módulos cargados. Un handler necesita `export`, `erase` o ambos, y un `name` único. Un módulo que está instalado pero apagado conserva su handler: sus datos siguen siendo del usuario.

**Exportar** (`PrivacyService.exportData`): una transacción, el `export` de cada handler en orden, para que la imagen sea consistente. Después se publica el evento `privacy.data_exported` (auditado).

**Borrar** (`PrivacyService.deleteAccount`):

```mermaid
sequenceDiagram
    participant U as Usuario
    participant C as PrivacyController
    participant S as PrivacyService
    participant H as Handlers
    U->>C: DELETE /privacy/account { password | code }
    C->>C: reautentica (código 2FA, contraseña o inicio de sesión reciente)
    C->>S: deleteAccount(userId)
    S->>S: anonymousId = deleted-<random>
    S->>H: erase() de cada módulo, UNA transacción
    Note over H: los archivos van a afterCommit()
    S->>S: COMMIT, después corre las tareas de afterCommit
    S->>S: cierra todas las sesiones
    C->>C: publica privacy.account_deleted (con el id anónimo)
    C-->>U: 200
```

1. **Reautenticación.** Un token robado por sí solo no debe poder borrar una cuenta: con 2FA activo se pide un código de la app autenticadora; si no, una contraseña; una cuenta solo social necesita un token más joven que `PRIVACY.REAUTH_MAX_AGE_SECONDS`. Un intento fallido cuenta como un login fallido (el bloqueo de la cuenta).
2. **Una transacción.** Cada `erase()` corre dentro de ella. Si uno falla, no se borra nada y se lanza el error. Ver [Transacciones y concurrencia](../core/transactions-and-concurrency.md).
3. **Después del commit.** Lo que una base de datos no puede revertir, como borrar los archivos guardados, se registra con `afterCommit(task)`. Solo corre si el commit funcionó; si uno falla, se escribe en los logs para que un administrador pueda borrar el archivo a mano.
4. **Qué pasa con cada tipo de dato:**

| Dato | Tratamiento |
|---|---|
| Perfil (`users`) | La fila se conserva, anonimizada (se quitan nombre, email, teléfono, dirección, 2FA y foto; contraseña desconocida; cuenta `closed`). |
| Consentimientos, documentos, notificaciones recibidas, preferencias, los comprobantes de pagos manuales | Se borran (los archivos después del commit). |
| Subidas (`uploads`, importaciones, extracciones) | Se borran las filas. Después del commit sale del almacenamiento lo que quedó a medio subir y cada archivo terminado de la persona (sin empresa, o en una app sin empresas). Un archivo terminado que subió dentro de una empresa es de la empresa (una fuente de su IA, su logo, una importación) y se queda, como cuando alguien deja un espacio de trabajo en los SaaS grandes. |
| Sesiones | Las abiertas se terminan; las filas se conservan con el id anónimo, sin IP y sin dispositivo. |
| Logs y auditoría | Se **conservan** pero anonimizados: el id del usuario pasa a ser el `anonymousId` aleatorio, se quita la IP, y el id del usuario se reemplaza dentro de `changes`. |
| Pagos y suscripciones | Se conservan, anonimizados (la contabilidad de un negocio normalmente debe guardarse); el método de pago guardado se olvida. Una tarjeta que un proveedor guarda para Tenshi (el token de Tilopay, guardado como `<token>|<correo>`) también se quita **en el proveedor** después del commit (`card-remove`), y cuando una suscripción termina; un fallo ahí se registra y nunca detiene el borrado. En Tenshi solo se guardan la marca y los últimos 4 dígitos de una tarjeta. |
| Datos de facturación (illing_details) | Van en la exportación (sección illing); se borran al eliminar la cuenta. En modo multiempresa pertenecen a la organización y se quedan con ella. |
| Recibos | Van en la exportación (sección 
eceipts, tal como se emitieron). Al eliminar la cuenta la fila **se queda** (número, montos, vendedor y pago: es un documento contable); en modo single se quita el comprador que lleva dentro (nombre, identificación fiscal, dirección, correo) y el dueño pasa a ser el id anónimo; en modo multiempresa el comprador es la empresa y se queda, solo se olvida a la persona que pagó. |

5. **Nunca el último super admin.** El handler del perfil se niega (409) a borrar al último super admin activo: siempre debe haber uno.
6. **El id anónimo es aleatorio** (`deleted-` más un token aleatorio). Un hash del id del usuario se podría rastrear de vuelta; un id aleatorio no.

### Consentimientos requeridos con versión

`PRIVACY.REQUIRED_CONSENTS` es una lista de `{ type, version }` (por ejemplo `terms` y `privacy` en `2026-01`; por defecto `[]`, el `tenshi-config.json` del repositorio pone esos dos). Una lista mala detiene el arranque y `config check` nombra el problema; con `billing` activo y la lista vacía el arranque avisa.

| Dónde | Qué hace |
|-------|----------|
| `GET /app/capabilities` (público) | `required_consents`: lo que el formulario de registro debe pedir. |
| `POST /auth/register` | `400 consents_required` con `data.missing` cuando falta un consentimiento requerido o tiene otra versión. No se crea nada. |
| `GET /me/context` | `consents_missing`: lo que esta cuenta no ha aceptado en la versión **actual** (cuenta el último permiso de cada tipo que no fue revocado). `[]` si todo está aceptado o nada se exige, y siempre para el super admin: dirige la plataforma y escribe esos textos, así que no acepta sus propios términos. |
| `POST /privacy/consents` | Acepta uno (`{ type, version }`). |
| `POST /privacy/consents/batch` | Acepta varios en una transacción: `{ "consents": [{ "type": "terms", "version": "2026-01" }, ...] }`, hasta 20, **todos o ninguno** (`400` si uno no es válido o la lista está vacía). Un evento `consent.granted` por consentimiento. |

**Una versión nueva de un texto.** Sube la `version` en la configuración (es live): toda cuenta verá ese consentimiento en `consents_missing` hasta aceptar la versión nueva, y los registros nuevos deben enviarla. Los permisos viejos quedan en el historial como prueba de qué se aceptó y cuándo. Pedir de nuevo cuando el texto cambia, y guardar la versión junto a la fecha, es **estándar de la industria** (es lo que esperan las auditorías tipo GDPR).

**¿Cuál elijo? Bloquear en el front o en el backend**

| | Bloquea el front (lo normal) | Bloquea el backend |
|---|------------------------------|--------------------|
| Cómo | La app lee `consents_missing` después del login y muestra la pantalla de aceptar antes de todo. | Un middleware de tu proyecto responde `403` en todas las rutas (menos `/privacy/*`, `/me/context` y el login) mientras la cuenta tenga consentimientos pendientes. |
| Bueno | Simple; un solo lugar decide la pantalla; nada que romper en la API. | Nadie puede saltárselo con un script o una app vieja. |
| Malo | Un script con un token todavía puede llamar a la API. | Una regla más en cada petición y todos los clientes deben manejar el `403`. |
| Elígelo cuando | Una app web o móvil normal. La mayoría de proyectos. | La ley o un contrato dice que nada puede pasar antes de aceptar (salud, finanzas). |

El backend **solo informa**, a propósito: si una cuenta sin la versión nueva puede seguir usando el producto es una decisión del producto, no del framework (unos dejan usarlo un tiempo, otros bloquean de inmediato), y un framework que bloquea por su cuenta también dejaría fuera a la gente de las mismas rutas que necesita para aceptar. Bloquear en el front e informar desde la API es la **práctica común**; bloquear en la API es la opción más estricta que algunos sectores necesitan. Para bloquear en el backend, lee `consents_missing` con `ContextService` (o `ConsentRepository.activeForUser` y `missingForAccount` de `tenshi/privacy/RequiredConsents.ts`) en un middleware que registras en `index.ts`, y deja pasar las rutas de privacidad, `/me/context` y el login.

## 4. Por qué se hizo así

- **Decisión:** un handler por módulo, registrado en `defineModule`, en lugar de una gran función «borrar usuario» en el módulo de privacidad. El módulo que es dueño de una tabla es el que sabe qué hacer con ella ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)). Un módulo nuevo que olvida su handler es un punto fácil de detectar en la revisión.
- **Alternativa descartada:** borrar físicamente la fila del usuario (y en cascada). Muchas tablas apuntan al usuario (pagos, auditoría, logs); una cascada borraría el rastro contable, y un borrado simple lo bloquearían las llaves foráneas. Anonimizar mantiene válidas las referencias.
- **Costo aceptado:** la fila de `users` nunca desaparece. Las columnas únicas (el email) reciben un valor que nadie puede tener (`@deleted.invalid`, un dominio inválido según el RFC 2606). Cada aplicación debe registrar las tablas que agrega y decidir qué debe conservar según sus leyes.
- **Una transacción** ([ADR 0009](../adr/0009-ambient-transactions-and-savepoints.md)): una cuenta borrada a medias es peor que una petición fallida.
- **Privacidad es un módulo central:** la exportación y el borrado son derechos, y el registro guarda los consentimientos. No se puede apagar.

## 5. Qué protege

- **El derecho de acceso:** el usuario recibe todo, en un archivo legible por máquinas, sin secretos.
- **El derecho al olvido:** los datos personales se borran o anonimizan en un solo paso atómico.
- **El daño de una cuenta tomada:** un token robado no puede borrar la cuenta (reautenticación), y se respeta el 2FA.
- **Integridad de la auditoría:** la auditoría se conserva, pero nadie puede encontrar a la persona en ella ([Auditoría y logs](audit-and-logs.md)).
- **Archivos huérfanos:** los archivos se borran solo después de un commit exitoso, y un fallo se reporta.
- **Errores comunes evitados:** olvidar una tabla (cada módulo es dueño de su handler), exportar una credencial (el handler del perfil usa una lista de permitidos («allow-list») de columnas, no una lista de bloqueo), el `Cache-Control` de la exportación (`no-store`).
- **Queda en tus manos:** registrar los handlers de tus propias tablas, y decidir con un abogado las obligaciones de retención (impuestos, fraude).

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/e2e/AuditPrivacy.e2e.test.ts` | `a registration with an unknown consent type is refused and creates nothing`; `consents: grant, list (history), revoke; unknown types and missing fields are 400`; `export: every module adds its section; never the password hash, the tokens or the 2FA secret`; `delete account: reauthentication, then the data is erased in one transaction, files removed, sessions closed; logs and audit kept anonymized`; `delete account with 2FA on asks for a code; a social-only account needs a recent login`. |
| `test/integration/SecurityStores.test.ts` | `consents keep their history: granting twice adds one row, revoking sets revoked_at`. |
| `test/e2e/PlatformAdmin.e2e.test.ts` | `privacy: the export has the preferences and the billing; the deletion erases them and keeps the payments anonymized`. |
| `test/e2e/Receipts.e2e.test.ts` | `privacy: the export has the billing details and the receipts; erasing the account keeps the receipt (number, amounts, seller) and forgets the person`. |
| `test/e2e/RbacSessions.e2e.test.ts` | `the last active super admin cannot be deleted, deactivated or erase its account; another one can`. |
| `test/e2e/Uploads.e2e.test.ts` | `exports and erases what the module keeps about a user (privacy)`. |
| `test/unit/ModuleRegistry.test.ts` | `registers the subscribers, queue handlers, privacy handlers and onLoad of the loaded modules only`. |

## 7. Para entrevistas

**P:** ¿Cómo implementas «borrar mi cuenta» cuando muchas tablas hacen referencia al usuario?
**R:** Anonimizas en lugar de borrar la fila, y dejas que cada módulo borre o anonimice sus propios datos. En Tenshi cada módulo registra un privacy handler. Todas las llamadas `erase()` corren en una transacción, así que es todo o nada, y los archivos guardados se borran después del commit.

**P:** ¿Por qué conservar el rastro de auditoría después de un borrado?
**R:** Es el registro de quién hizo qué; borrarlo ocultaría incidentes. Lo que se quita es el vínculo personal: el id del usuario pasa a ser un id anónimo aleatorio y la IP se limpia, incluidas las menciones del id dentro del JSON de `changes`.

**P:** ¿Por qué pedir una contraseña antes de borrar una cuenta si el usuario tiene un token válido?
**R:** Los tokens se pueden robar. Una acción destructiva e irreversible necesita una prueba de identidad en ese momento: un código 2FA, la contraseña o, para cuentas solo sociales, un login muy reciente.

**P:** ¿Por qué un id anónimo aleatorio y no un hash del id del usuario?
**R:** Un hash de un id conocido lo puede recalcular cualquiera que tenga el id y así vincular de nuevo los datos. Un valor aleatorio no tiene relación con el original.

**P:** ¿Puede el último administrador borrar su cuenta?
**R:** No. El handler del perfil comprueba que exista otro super admin activo y responde 409, para que el sistema nunca se quede sin uno.

## 8. Pruébalo tú

Corre la prueba unitaria que demuestra que los privacy handlers se registran solo para los módulos cargados (no necesita base de datos):

```bash
npx jest test/unit/ModuleRegistry.test.ts -t "privacy handlers" --coverage=false
```

Deberías ver pasar 4 pruebas, entre ellas `registers the subscribers, queue handlers, privacy handlers and onLoad of the loaded modules only`. Después lee `tenshi/builtin/log/privacy/LogPrivacy.ts` y escribe, en papel, el handler que necesitaría un módulo nuevo `orders` (qué exportar, qué borrar, qué conservar).

---
**Anterior:** [Auditoría y logs](audit-and-logs.md) · **Siguiente:** [Notificaciones y correo](notifications-and-email.md) · **Índice:** [Índice de la documentación](../README.md)
