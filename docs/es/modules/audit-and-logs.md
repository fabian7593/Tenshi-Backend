# Auditoría y logs

> **Módulos cubiertos:** `audit`, `logs`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 11 min
> English: [original](../../en/modules/audit-and-logs.md)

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

La **auditoría** responde «¿quién hizo qué, cuándo y desde dónde?». Es una tabla (`audit_logs`) con una fila por cada acción importante, y una ruta de solo lectura para el administrador.

Los **logs** responden «¿qué pasó dentro del servidor?». Son el registro técnico: errores, seguimiento de inicios de sesión y mensajes que llegan desde el front end. Los dos módulos son del núcleo: siempre están activos.

## 2. Un ejemplo pequeño y completo

Un administrador cambia el nombre de un elemento de una lista (una fila de UDC, mira [Plataforma](platform.md)). Nadie llama al módulo de auditoría: el servicio genérico publica un evento y la auditoría lo escucha. Después el administrador lee el registro de auditoría.

**Paso 1, un cambio** (el id de la petición es opcional; si envías `X-Request-Id` con 8 a 64 caracteres seguros, Tenshi lo conserva; si no, crea uno):

```bash
curl -X PUT "http://localhost:3000/udc/edit?id=1791" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "name": "Clothes" }'
```

**Paso 2, leer la auditoría:**

```bash
curl "http://localhost:3000/audit?action=entity.updated&entity=UnitDynamicCentral&size=1&page=1" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": {
    "id": 1,
    "message": "Success",
    "http_code": 200
  },
  "data": [
    {
      "id": 35749,
      "created_date": "2026-11-30T00:08:36.000Z",
      "action": "entity.updated",
      "actor_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "actor_role": "d506c833-e99f-4333-a5ed-219c06682df2",
      "entity": "UnitDynamicCentral",
      "entity_id": "1791",
      "is_security": false,
      "changes": {
        "name": {
          "from": "Clothing",
          "to": "Clothes"
        }
      },
      "ip_address": "127.0.0.1",
      "request_id": "7c48aa81-adcf-456a-8439-cee5724180ec"
    }
  ],
  "info": "Get Entries Successful",
  "pagination": {
    "total": 1,
    "page": 1,
    "size": 1,
    "total_pages": 1
  }
}
```

| Campo | Significado |
|---|---|
| `action` | El nombre del evento, siempre con el estilo `module.action`: `entity.updated`, `user.logged_in`, `payment.refunded`. |
| `actor_id`, `actor_role` | Quién lo hizo: el id del usuario y el código del rol del token. `null` si fue el sistema (un job). |
| `actor` | Quién lo hizo, en palabras: `{ "id", "name", "email" }`. `null` cuando fue el sistema o cuando la cuenta ya no existe. |
| `entity`, `entity_id` | Sobre qué se hizo. |
| `about` | La persona o la cosa sobre la que se hizo, en palabras, cuando tiene nombre: `{ "kind", "name", "email" }` (`kind` es `person`, `company`, `role`, `plan` u `other`). |
| `company`, `role` | El nombre de la empresa y el nombre del rol de los que habla la fila, o `null`. |
| `is_security` | `true` para los eventos que no se pueden apagar (mira más abajo). |
| `changes` | Qué cambió, como `{ "from", "to" }` por campo. Los campos sensibles aparecen como `"***"`. |
| `ip_address` | La IP de la petición. |
| `request_id` | El id de la petición (`X-Request-Id`): todas las filas de una misma petición lo comparten. |
| `pagination` | Como en toda lista: `total`, `page`, `size`, `total_pages`. |

**Paso 3, solo los eventos de seguridad** (aquí, inicios de sesión):

```bash
curl "http://localhost:3000/audit?security=true&action=user.logged_in&size=1&page=1" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    {
      "id": 35747,
      "created_date": "2026-11-30T00:08:36.000Z",
      "action": "user.logged_in",
      "actor_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "actor_role": null,
      "entity": "User",
      "entity_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "is_security": true,
      "changes": { "method": "password", "provider": null, "two_factor": false },
      "ip_address": "127.0.0.1",
      "request_id": "cf24dbd2-32bd-4630-8e81-9906ac29cd4b"
    }
  ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 1, "total_pages": 1 }
}
```

**El módulo de logs** es diferente: sirve para mensajes técnicos. El front end puede agregar uno y el administrador puede filtrarlos.

```bash
curl -X POST http://localhost:3000/log/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "method": "checkout", "class": "CartPage", "message": "button clicked", "type": "INFO", "environment": "docs" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 16877,
    "method": "checkout",
    "class": "CartPage",
    "type": "INFO",
    "action": null,
    "https": null,
    "message": "docs-w4-mx2ifhcz button clicked",
    "data": null,
    "created_date": "2026-11-30T00:08:37.000Z",
    "environment": "docs",
    "ip_address": null,
    "user_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf"
  },
  "info": "Insert Entry Successful"
}
```

(El `message` muestra un prefijo de ejecución porque lo capturó una prueba.) Si los lees de nuevo con `GET /log/get_by_filters?environment=docs&size=1&page=1`, devuelve los mismos campos, con dos más (`platform`, `device_information`). Una cosa que debes saber: el procedimiento almacenado que lista los logs devuelve sus filas dentro de un arreglo extra, así que `data` es `[[ { ...log } ]]` y no hay bloque `pagination`.

## 3. Cómo funciona por dentro

**Los endpoints nunca llaman a la auditoría.** El flujo:

```mermaid
flowchart LR
    A[Endpoint] --> B[GenericService]
    B -->|publishes entity.updated| C[EventBus]
    C -->|after the commit| D[AuditSubscribers]
    D --> E[recordAudit]
    E --> F[(audit_logs)]
    G[GET /audit] --> F
```

1. Un servicio cambia datos y publica un evento (`entity.created`, `user.logged_in`, `role.permissions_changed`...). Dentro de una [transacción](../core/transactions-and-concurrency.md) el evento espera al commit, así que un rollback no deja ninguna fila de auditoría.
2. `tenshi/audit/AuditSubscribers.ts` tiene un mapeo por evento: elige los campos `entity`, `entity_id`, `actor` y `changes`. Los eventos de otros módulos declarados como `auditedActions` usan un mapeo genérico: el cuerpo (payload) sin el contexto.
3. `recordAudit` (`tenshi/audit/AuditRecorder.ts`) arma la fila: enmascara los campos sensibles, recorta los textos al tamaño de la columna (`changes` a 16 000 caracteres) y la inserta. Los suscriptores son «sync»: la fila ya existe antes de que el cliente reciba su respuesta.
4. `recordAudit` **nunca lanza un error**. Si no se puede escribir la fila, el fallo va a la tabla de logs y la petición sigue. Hacer fallar la petición por un problema de auditoría convertiría un incidente pequeño en una caída.

**Auditoría obligatoria.** `AUDIT.ENABLED=false` apaga solo las filas que no son eventos de seguridad ni acciones declaradas (las filas genéricas `entity.*` y algunas otras, como `user.registered`). Dos tipos de fila siempre se escriben:

| Tipo | Dónde se define | Retención |
|---|---|---|
| Eventos de seguridad | `tenshi/audit/SecurityEvents.ts` (`SECURITY_AUDIT_ACTIONS`), guardados con `is_security = 1` | `AUDIT.SECURITY_RETENTION_DAYS` |
| Acciones declaradas | `auditedActions` en el `defineModule` de cada módulo | `AUDIT.RETENTION_DAYS` |

La lista de seguridad incluye los inicios de sesión (buenos y malos), los cierres de sesión, las sesiones revocadas, 2FA activado y desactivado, los cambios de contraseña, los cambios de roles y permisos, `config.changed`, `module.enabled` y `module.disabled`, las aprobaciones manuales de pagos y los reembolsos, `privacy.data_exported` y `privacy.account_deleted`, los eventos de organización y `tenant.bypassed`.

**Nombres.** Toda acción auditada es `module.action` en minúsculas (`payment.refunded`, `consent.granted`). Una prueba comprueba que los nombres declarados por los módulos son los mismos que los eventos que publican.

**Configuración** (mira [CONFIGURATION](../CONFIGURATION.md)):

| Clave | Por defecto | Significado |
|---|---|---|
| `AUDIT.ENABLED` | `true` | Filas genéricas `entity.*`. Los eventos de seguridad y las acciones declaradas la ignoran. |
| `AUDIT.MASK_FIELDS` | `password, token, secret, api_key, apikey, authorization, code_hash, cookie, two_factor_*` | Un nombre con `*` al final coincide por prefijo; cualquier otra entrada coincide si el nombre del campo la contiene. |
| `AUDIT.RETENTION_DAYS` | `365` | Las filas más viejas que esto se borran (0 las conserva para siempre). |
| `AUDIT.SECURITY_RETENTION_DAYS` | `730` | Filas de seguridad. Nunca menos que la clave anterior; 0 las conserva para siempre. |
| `LOG.LOG_SERVER`, `LOG.LOG_DATABASE`, `LOG.LOG_TRACEABILLITY`, `LOG.LOG_FILE`, `LOG.LOG_MIDDLEWARE` | mira `tenshi-config.json` | Qué registran los logs y dónde. |

**Retención.** El job diario `tenshi:purge-audit-logs` (03:40) borra en lotes de 5 000 filas, así que una tabla grande nunca mantiene un bloqueo largo. En un clúster solo lo ejecuta el primer proceso.

**Rutas y permisos**

| Ruta | Permiso | Notas |
|---|---|---|
| `GET /audit` | `audit.get_all` (solo administrador) | Filtros: `user_id`, `actor_id`, `action`, `entity`, `entity_id`, `request_id`, `security=true\|false`, `person` (parte de un nombre o de un correo: lo que hizo y lo que se le hizo a su cuenta), `topic` (`access`, `accounts`, `roles`, `companies`, `money`, `ai`, `platform`, `data`; otro da 400), `from`, `to` (un día como `2026-12-20`, que como `to` cuenta entero, o ISO 8601; una fecha inválida da 400), `page`, `size`. Lo más nuevo primero. |

**Ejemplo.** Alguien escribe a soporte: «ayer todavía veía los usuarios y hoy no». Pide lo que pasó con esa persona y los roles, sin saber el nombre de ningún evento:

```bash
curl "http://localhost:3000/audit?person=ana@example.com&topic=roles&from=2026-12-19&to=2026-12-20" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

La fila dice quién lo cambió (`actor.name`), de quién era el rol (`about.name`) y qué rol tiene ahora (`role`).

**Las otras rutas de este módulo**

| Ruta | Permiso | Notas |
|---|---|---|
| `POST /log/add` | módulo de rol `LOG` | Obligatorios: `method`, `class`, `message`. |
| `GET /log/get_by_filters` | módulo de rol `LOG` | Filtros: `environment`, `user_id`, `type`, `page`, `size`. |
| `GET /logs` | `log.get_all` (de la plataforma: nunca el admin de una empresa) | Para la pantalla de Logs del super admin. Filtros: `from`, `to` (un día como `2026-12-20` es el día entero, o ISO 8601), `level` (`error`, `warning`, `info`), `q` (un texto del mensaje, el método, la clase o la acción), `starts` (junto con `q`: comienzos de mensajes que también cuentan como encontrados, uno por línea; la web dice los mensajes de todos los días en el idioma de la persona y manda cuáles tienen las palabras buscadas), `person` (un email o un nombre, o parte de ellos, o un id de usuario), `routine` (`true` trae también las tareas automáticas que terminaron bien, que quedan fuera porque corren cada minuto; una que falló siempre está), `page`, `size`. Lo más nuevo primero, con `pagination`. Cada fila: el nivel, el mensaje, la persona de la que trata (nombre y email) y sus detalles técnicos aparte. Una fecha o un nivel mal escritos dan 400 con `reason`. |

**El nivel de una línea del log.** La tabla no tiene una columna para eso, así que `GET /logs` lo lee del tipo y del estado HTTP: **error** es el tipo `ERROR` (o `SERVICE_UNAVAILABLE`, `BAD_GATEWAY`, `AI_UNAVAILABLE`) o un estado de 500 o más; **aviso** es el tipo `WARN` o un rechazo (`UNAUTHORIZED`, `NOT_FOUND`, `VALIDATIONS`... o un estado de 400 a 499); **info** es el resto (un inicio de sesión, un trabajo, un éxito). Ejemplo: al dueño de un SaaS le llega la queja «no puedo pagar»; abre Logs, escribe el email de la persona, elige «Errores» y ve el cobro fallido de las 10:42 con sus detalles plegados.

**Log frente a auditoría.**

| | Log (`logs`) | Auditoría (`audit_logs`) |
|---|---|---|
| Pregunta | ¿Qué salió mal o qué pasó en el servidor? | ¿Quién hizo qué? |
| Quién lo escribe | El código (`insertLogBackend`), el front end, el seguimiento de peticiones | Solo los suscriptores de eventos |
| Audiencia | Desarrolladores y operaciones | Seguridad, soporte y cumplimiento |
| En un rollback | Se escribe fuera de la transacción a propósito: el log de un error sobrevive | Se descarta con la transacción: nadie audita lo que no pasó |
| Retención | Ninguna por defecto (la tabla crece; planea una limpieza) | Job diario, más larga para los eventos de seguridad |
| Secretos | Enmascarados por `maskSecretsForLog` (tokens, hashes de contraseñas) y recortados al tamaño de la columna | Enmascarados por nombre de campo (`AUDIT.MASK_FIELDS`) |

## 4. Por qué se hizo así

- **Decisión:** la auditoría escucha eventos en vez de ser llamada desde cada endpoint, y su núcleo de seguridad es obligatorio. Un módulo nuevo obtiene auditoría publicando un evento o declarando `auditedActions` (mira el [ADR 0008](../adr/0008-modules-as-single-source-of-truth.md): la declaración del módulo es la única fuente de verdad).
- **Alternativa descartada:** una llamada `audit()` en cada controlador. Es fácil olvidar una, y la que olvidas es la sensible. Otra idea descartada: permitir apagar toda la auditoría con un solo interruptor, lo que dejaría que una mala configuración oculte un ataque a los inicios de sesión.
- **Costo aceptado:** la auditoría depende, al final, de los nombres de los eventos. Si un módulo publica el evento con otro nombre, no aparece ninguna fila; por eso una prueba de convenciones compara los nombres. Además, una fila que no se puede escribir solo se reporta (nunca hace fallar la petición): en una caída real puedes perder filas, y se eligió eso antes que perder disponibilidad.
- **Retención:** las filas de seguridad se guardan más tiempo porque las investigaciones después de un incidente suelen mirar meses atrás.

## 5. Qué protege

- **Responsabilidad:** cada inicio de sesión, cambio de rol, reembolso, recarga de configuración y cambio de módulo tiene un actor, una IP y un id de petición.
- **Secretos:** las contraseñas, los tokens y las columnas de 2FA se vuelven `"***"` antes de llegar a la tabla. Una prueba comprueba que ningún hash de bcrypt aparece en las filas.
- **Manipulación apagando la auditoría:** `AUDIT.ENABLED=false` no puede ocultar un evento de seguridad.
- **Privacidad:** la auditoría se conserva cuando se borra una cuenta, pero anonimizada (mira [Privacidad](privacy.md)).
- **Tablas grandes:** la limpieza se hace en lotes.
- **Errores comunes que se evitan:** registrar un objeto de usuario completo (usa ids), escribir la auditoría dentro del controlador (usa un evento) y hacer fallar una petición por un fallo al escribir la auditoría.
- **Queda en tus manos:** la tabla `logs` no tiene un job de retención: programa una limpieza y nunca pases tokens ni objetos de usuario completos como `data`.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/e2e/AuditPrivacy.e2e.test.ts` | `GenericService publishes entity.created/updated/deleted; the audit keeps who, what, from where and the request id`; `the sensitive fields never reach the audit ...`; `a failed login is audited with its reason (without any password)`; `GET /audit: only the admin, with filters and pages; an invalid date is a 400`. |
| `test/integration/RbacAndSessions.test.ts` | `with AUDIT.ENABLED=false the security events are still written (marked), and they are kept longer`. |
| `test/e2e/RbacSessions.e2e.test.ts` | `the security events are audited even with AUDIT.ENABLED=false; GET /audit filters by user, security and dates`. |
| `test/integration/SecurityStores.test.ts` | `the audit writes masked rows (directly and from the events), and nothing when AUDIT.ENABLED is false`; `an audit row that cannot be written is reported, never thrown`; `the retention job deletes the rows older than AUDIT.RETENTION_DAYS (0 keeps everything)`. |
| `test/unit/Conventions.test.ts` | `every audited action of a module is named like the event it records`. |
| `test/integration/UserAndLogs.test.ts` | `writes masked and truncated logs to the database`. |
| `test/e2e/TwoFactor.e2e.test.ts` | `the audit has the 2FA changes and the failed codes; the secret is never in it`. |
| `test/e2e/EmailOperations.e2e.test.ts` | `searches the logs by text, level, person and dates, the person in words and the details apart`. |
| `test/unit/EmailOperations.test.ts` | `logs: the level of a line and the dates of the search`. |

## 7. Para entrevistas

**P:** ¿Cuál es la diferencia entre un log y un registro de auditoría?
**R:** Un log es para desarrolladores: qué hizo el sistema y qué errores ocurrieron. Un registro de auditoría es para responsabilidad: quién hizo qué acción de negocio, con actor, hora, IP y el cambio. En Tenshi el log se escribe fuera de la transacción (así un log de error sobrevive a un rollback) y la auditoría está atada al commit (así nunca registra algo que no pasó).

**P:** ¿Por qué una parte de la auditoría es obligatoria?
**R:** Si toda la auditoría se pudiera apagar, los eventos que más importan, como los inicios de sesión y los cambios de rol, podrían quedar ocultos por un error de configuración. Tenshi escribe los eventos de seguridad y las `auditedActions` de cada módulo aunque `AUDIT.ENABLED` sea false.

**P:** ¿Cómo evitas guardar secretos en una tabla de auditoría?
**R:** Enmascaras por nombre de campo antes de guardar (`AUDIT.MASK_FIELDS`, a cualquier profundidad), recortas los textos al tamaño de la columna y nunca guardas el cuerpo de la petición tal cual. Una prueba busca hashes de bcrypt en las filas.

**P:** ¿Qué pasa si falla el insert de la auditoría?
**R:** `recordAudit` atrapa el error, lo escribe en la tabla de logs y retorna. La petición sigue. Es un intercambio: disponibilidad por encima de completitud para este único tipo de fallo.

**P:** ¿Cómo rastreas todo lo que hizo una petición?
**R:** Cada petición tiene un `X-Request-Id` (se conserva el del cliente cuando es seguro; si no, un UUID). Las filas de auditoría y los eventos lo llevan, así que `GET /audit?request_id=...` te da toda la historia.

## 8. Pruébalo tú

Corre las pruebas de los stores de seguridad (necesitas una base de datos de pruebas, mira [TESTING](../TESTING.md)). El filtro coincide con el nombre de toda la suite, así que se ejecutan las 8 pruebas; lee las últimas tres, que son sobre la auditoría:

```bash
npx jest test/integration/SecurityStores.test.ts -t "audit" --runInBand --coverage=false
```

Observa que una prueba demuestra el enmascarado, otra demuestra que un insert roto no lanza un error y otra demuestra el job de retención. Luego abre `tenshi/audit/SecurityEvents.ts`, elige un evento y busca dónde se publica con `grep -rn "user.password_changed" tenshi`.

---
**Anterior:** [OpenAPI, Postman y el cliente TypeScript](openapi-and-generator.md) · **Siguiente:** [Privacidad: exportar y borrar](privacy.md) · **Índice:** [Índice de la documentación](../README.md)
