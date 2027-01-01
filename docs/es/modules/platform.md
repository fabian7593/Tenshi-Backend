# Plataforma: configuración, flags, UDC, health, preferencias

> **Módulos cubiertos:** `config`, `health`, `preferences`, `udc`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 13 min
> English: [original](../../en/modules/platform.md)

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

Estos cuatro módulos son la «plataforma» que toda app necesita:

- `config`: cambias el archivo de configuración y el servidor en marcha lo sigue, sin reiniciar. También enciende y apaga **módulos** y **feature flags** (interruptores de función).
- `health`: dos rutas para balanceadores de carga y Docker (`/health` y `/ready`).
- `preferences`: los ajustes de cada usuario (idioma, tema, canales de notificación), y `GET /features` para el front end.
- `udc` (unit dynamic central): listas pequeñas de la app (categorías, regiones, motivos) que una persona administradora edita sin hacer un despliegue.

`config` y `health` son del núcleo (siempre activos). `preferences` y `udc` vienen activos por defecto, pero se pueden apagar. Sin `preferences` todos los avisos se envían igual, en el idioma de la cuenta, y `GET /me/notices` responde cada canal como fijo: no hay dónde guardar una elección.

## 2. Un ejemplo pequeño y completo

**Paso 1, las revisiones de salud.** No hace falta token ni API key: se montan antes de las revisiones de seguridad.

```bash
curl http://localhost:3000/health
curl http://localhost:3000/ready
```

```json
{ "status": "ok" }
```

```json
{
  "status": "ready",
  "checks": { "database": "up" }
}
```

`/health` responde `200` mientras el proceso corre (sin base de datos). `/ready` hace ping a la base de datos; responde `503` con `"status": "unavailable"` cuando ella no responde, y `503` con `"status": "shutting_down"` mientras el proceso se cierra.

**Paso 2, una lista UDC.** Primero los tipos permitidos, luego una fila nueva, luego la lista.

```bash
curl http://localhost:3000/udc/types \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": ["CATEGORY", "REASON", "REFUND_REASON", "REGION"],
  "info": "Get Entries Successful"
}
```

```bash
curl -X POST http://localhost:3000/udc/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "clothing", "name": "Clothing", "type": "CATEGORY", "value1": "clothing", "metadata": { "color": "red" } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 1791,
    "code": "clothing",
    "name": "Clothing",
    "type": "CATEGORY",
    "father_code": null,
    "description": null,
    "value1": "clothing",
    "value2": null,
    "country_iso_code": null,
    "metadata": { "color": "red" },
    "created_date": "2026-11-30T00:08:36.000Z",
    "updated_date": null,
    "user_id": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
    "user_updated_id": null
  },
  "info": "Insert Entry Successful"
}
```

| Campo | Significado |
|---|---|
| `name` | Lo que lee la gente, en el idioma por defecto. El único obligatorio. |
| `translations` | El nombre en otros idiomas: `{ "es": { "name": "Ropa" } }`. |
| `code` | Lo que guardan las filas de la aplicación. Nunca cambia. Sin él, se arma uno con el tipo y el nombre (`CATEGORY_CLOTHING`). |
| `type` | Uno de los de `GET /udc/types`. Un tipo desconocido da un 400. Sin `code`, es obligatorio. |
| `value1`, `value2`, `description` | Textos opcionales para lo que la aplicación necesite. |
| `father_code` | El código de una fila padre, para formar un árbol (región, luego ciudad). |
| `metadata` | **Objeto** JSON opcional (hasta 10 000 caracteres). Un arreglo o un texto da un 400. |

Un tipo desconocido se rechaza:

```json
{
  "status": { "id": 6, "message": "Validations Error", "http_code": 400 },
  "data": null,
  "info": "Unknown UDC type: use one of the types the modules declare or UDC.TYPES of the configuration (GET /udc/types)"
}
```

Y la lista, con los filtros `type`, `code`, `id`, `father_code` (la respuesta tiene la misma forma que la fila de arriba, más un bloque `pagination`):

```bash
curl "http://localhost:3000/udc/get_all?type=CATEGORY&code=clothing" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [ { "id": 1791, "code": "clothing", "name": "Clothes", "type": "CATEGORY", "metadata": { "color": "red" } } ],
  "info": "Get Entries Successful",
  "pagination": { "total": 1, "page": 1, "size": 50, "total_pages": 1 }
}
```

(Aquí la fila está acortada; en la respuesta real la fila tiene todos los campos de la anterior. Su `name` es `Clothes` porque se editó entre las dos llamadas, y la lista ya mostró el nombre nuevo: la edición vació la caché.)

**Paso 3, preferencias del usuario.** La persona lee sus ajustes, con las definiciones que el front end necesita para dibujar un formulario.

```bash
curl http://localhost:3000/me/preferences \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "preferences": {
      "language": "en",
      "theme": "system",
      "notification_channels": {}
    },
    "definitions": [
      {
        "key": "language",
        "type": "enum",
        "description": "Language of the emails and of the front end",
        "default": "en",
        "values": ["en", "es", "pt-BR", "zh-CN", "ja"]
      },
      {
        "key": "theme",
        "type": "enum",
        "description": "Color theme of the front end",
        "default": "system",
        "values": ["system", "light", "dark"]
      },
      {
        "key": "notification_channels",
        "type": "channels",
        "description": "Channels of each kind of notification ({ \"WELCOME\": [\"in_app\"] }; \"*\" = every other kind). Empty = all the channels of each notification",
        "default": {},
        "values": ["email", "in_app"]
      }
    ]
  },
  "info": "Get Entry Successful"
}
```

Luego guarda un cambio. Primero se revisan todas las claves y se guardan juntas (todo o nada); un valor `null` devuelve una clave a su valor por defecto.

```bash
curl -X PUT http://localhost:3000/me/preferences \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "theme": "dark", "notification_channels": { "ORDER_SHIPPED": ["in_app"] } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "preferences": {
      "language": "en",
      "theme": "dark",
      "notification_channels": { "ORDER_SHIPPED": ["in_app"] }
    }
  },
  "info": "Preferences saved"
}
```

Un valor incorrecto nombra la clave: `{ "theme": "neon" }` responde `400` con `"info": "theme: must be one of system, light, dark"`.

**Paso 4, los feature flags que tiene la persona:**

```bash
curl http://localhost:3000/features \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "features": [], "plan": "free" },
  "info": "Get Entries Successful"
}
```

`features` es la lista de flags que están **activos para esta persona** (aquí vacía: el flag `new_dashboard` de la configuración de ejemplo es un despliegue gradual al 50 por ciento, y el número fijo de esta persona para ese flag es 62.78, mayor que 50). `plan` es el código del plan cuando el módulo de facturación está activo.

**Paso 5, apagar un módulo sin reiniciar.** Edita `tenshi-config.json`, pon `"udc": false` dentro de `MODULES` y guarda. Un momento después el servidor escribe en el registro `tenshi-config.json applied without a restart: MODULES.udc` y las rutas de ese módulo responden:

```json
{
  "status": { "id": 8, "message": "Not Found", "http_code": 404 },
  "data": null,
  "info": "This module is turned off: set MODULES.udc to true in the configuration (no restart needed)"
}
```

Vuelve a ponerlo en `true` y las rutas responden `200` otra vez. Los datos del módulo nunca se tocan.

## 3. Cómo funciona por dentro

### Configuración y recarga en caliente

`ConfigManager` (`tenshi/config/ConfigManager.ts`) vigila el archivo cuando `SERVER.CONFIG_HOT_RELOAD` es `true` (el valor por defecto). Los pasos de una recarga:

```mermaid
flowchart TD
    A[Se guarda el archivo] --> B[Espera 300 ms después del último guardado]
    B --> C{¿Es un objeto JSON válido? ¿siguen ahí las secciones y las llaves obligatorias?}
    C -->|no| X[Rechazado: sigue la configuración en uso, el log dice por qué]
    C --> D[Aplica las variables de entorno, llena los valores por defecto, StartupGuard en producción]
    D --> E{¿Se cumplen las reglas de los módulos? nada que haga falta queda apagado}
    E -->|no| X
    E --> F[Escribe los valores nuevos DENTRO de los objetos que ya están en uso]
    F --> G[Publica config.changed]
    G --> H[Reacciones: rearma IA, OAuth, pagos, email, archivos, roles]
    G --> I[Auditoría: config.changed y module.enabled / module.disabled]
```

1. El texto nuevo debe ser un objeto JSON con todas las secciones que tiene el archivo en uso, y las claves sin las que el servidor no puede vivir (`SERVER.PORT`, `DB.HOST`, `DB.NAME`, `JWT.MAIN_TOKEN.SECRET_KEY`). Un archivo guardado a medias nunca se toma.
2. Las variables de entorno se vuelven a aplicar encima, se llenan los valores por defecto, y en producción la protección de arranque («startup guard») debe aceptarlo.
3. Se revisan las reglas de los módulos: no puedes apagar un módulo que otro módulo necesita.
4. Los valores se escriben **dentro de los mismos objetos** (`applyInPlace`), así que un módulo que guardó `config.AI` ve los valores nuevos en su próxima lectura.
5. El evento `config.changed` se publica con los **nombres** de las claves cambiadas, nunca con sus valores (un valor puede ser un secreto). La auditoría escribe una fila `config.changed`, más `module.enabled` o `module.disabled` por cada módulo que cambió ([Auditoría y registros](audit-and-logs.md)).
6. Las fábricas que construyen algo desde la configuración y lo conservan (proveedores de IA, proveedores de OAuth, proveedores de pago, el transporte de correo, el almacenamiento de archivos, el servicio de permisos) se vacían con `tenshi/config/ConfigReactions.ts`, así que la siguiente petición las construye de nuevo.

En un clúster de PM2 cada proceso vigila el archivo y se recarga por sí solo.

**Claves en vivo y claves que piden reinicio.** La mayoría de las claves se leen en cada petición: límites de peticiones («rate limit»), CORS, modo de mantenimiento, `MODULES`, feature flags, ajustes de JWT, `DB.TRANSACTION_RETRIES`. Unas pocas se leen una sola vez al arrancar (`RESTART_KEYS` en `tenshi/config/ConfigReload.ts`): el valor nuevo se aplica al objeto, pero solo surte efecto después de un reinicio (`pm2 reload`), y el registro lo dice.

| Necesita reinicio | Por qué |
|---|---|
| `SERVER.PORT`, `SERVER.SHUTDOWN_TIMEOUT_MS`, `SERVER.CONFIG_HOT_RELOAD` | El socket y el vigilante arrancan una sola vez. |
| `DB` (host, puerto, pool...) | La conexión se abre una vez; las migraciones corrieron sobre ella. (`DB.TRANSACTION_RETRIES` y `DB.TRANSACTION_RETRY_DELAY_MS` son en vivo.) |
| `VECTOR.DIMENSIONS`, `VECTOR.DISTANCE`, `VECTOR.M` | Vienen de las migraciones. |
| `JOBS.ENABLED`, `JOBS.TIMEZONE` | El planificador arranca sus jobs una vez. |
| `URL_FILES.REGEX_JSON` | Se carga una vez. |
| `TENANCY.MODE` | El proceso conserva el modo que leyó al arrancar. |
| `CACHE.DRIVER`, `CACHE.PREFIX`, `CACHE.MAX_KEYS`, `CACHE.REDIS` | El driver de la caché se construye una vez. |

**Encender** un módulo que este proceso no cargó al arrancar también necesita un reinicio (sus entidades y migraciones no se cargaron). **Apagar** uno es inmediato.

### Módulos y feature flags

- `MODULES.<name>` es el interruptor único de un módulo opcional ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)). Apagado significa: sus rutas responden 404 con el mensaje de arriba, sus jobs programados se saltan su ejecución, la cola no toma sus tipos de job, y sus suscriptores de eventos no escuchan. La tabla `tenshi_modules` guarda las fechas; `npm run module:status` muestra el estado.
- `FEATURE_FLAGS` en la configuración sirve para cosas más pequeñas que un módulo. Cada flag tiene `ENABLED`, y opcionalmente `ROLES`, `USERS` y `PERCENTAGE`:

```json
"FEATURE_FLAGS": {
  "new_dashboard": { "ENABLED": true, "ROLES": [], "USERS": [], "PERCENTAGE": 50 }
}
```

| Regla | Resultado |
|---|---|
| `ENABLED: false` | Apagado para todos, incluso para los planes (un interruptor de emergencia, «kill switch»). |
| Sin `ROLES`, `USERS` ni `PERCENTAGE` | Encendido para todos. |
| La persona está en `USERS`, o su rol está en `ROLES`, o su plan incluye la función | Encendido. |
| `PERCENTAGE: 20` | Un hash de `"<flag>:<user id>"` le da a cada persona un número fijo de 0 a 99.99; por debajo de 20 significa encendido. La misma persona siempre recibe la misma respuesta, y cada flag elige un grupo distinto de personas. No hace falta ninguna tabla. |

En el código, `isFeatureEnabled("new_dashboard", { id, role })`, o protege una ruta con `requireFeature("new_dashboard")` (`tenshi/middlewares/FeatureFlagMiddleware.ts`): cuando está apagado, la ruta responde un 404, como si no existiera.

**La pantalla de Feature flags.** `GET /features/flags` (permiso `module.read`, el mismo de la pantalla de Módulos: de la plataforma, nunca el admin de una empresa) lista cada flag de `FEATURE_FLAGS` y cada función de un plan, descritos: `reach` es `off`, `everyone`, `some` (algunos roles, algunas personas, un porcentaje y/o los planes que la incluyen) o `plans_only` (solo en un plan; la web no los lista, porque lo que da un plan se ve y se cambia en el plan). Nombra los roles y los planes en el idioma de la petición y cuenta las personas de `USERS`, nunca sus ids. Es de solo lectura a propósito: un flag cambia en la configuración del proyecto, revisada como el código, para que nadie encienda media función desde una pantalla. Ejemplo: un SaaS de cursos en línea prueba un reproductor nuevo con el 20 % de los alumnos; el super admin ve «Reproductor nuevo: algunas personas, el 20 % de la gente» y sabe dónde se decide.

### Health

`tenshi/builtin/health/routers/HealthRoutes.ts`. El módulo define `mountsBeforeSecurity: true`, así que las rutas están antes del modo de mantenimiento, el límite de peticiones, el JWT y la API key. Son rutas de protocolo, marcadas `noProbe()` en el generador de contratos. `/ready` espera como máximo 2 segundos a la base de datos. Durante un cierre ordenado (SIGTERM) responde `503 shutting_down`, así el balanceador deja de enviar tráfico mientras terminan las peticiones en curso.

### Preferencias

`tenshi/preferences/PreferenceRegistry.ts` es un registro: una clave que no está registrada se rechaza, así la API nunca guarda datos arbitrarios. Las claves incluidas son `language` (`PREFERENCES.LANGUAGES`; guardarla también escribe `users.language`, así la cuenta tiene un solo idioma: mira [Idiomas](i18n.md)), `theme` (`PREFERENCES.THEMES`) y `notification_channels` (la usa [Notificaciones y correo](notifications-and-email.md)). Tu app agrega las suyas:

```ts
registerPreference({
    key: "weekly_digest", type: "boolean", description: "Receive a summary every Monday",
    defaultValue: () => true,
});
```

Tipos: `enum`, `boolean`, `string` (hasta 200 caracteres por defecto) y `channels`. Las rutas son `GET /me/preferences`, `PUT /me/preferences` y `GET /features`. Usan el JWT y no tienen módulo de permisos, porque cada persona solo accede a sus propios datos. Las preferencias van en la exportación de privacidad y se borran junto con la cuenta ([Privacidad](privacy.md)).

### UDC (unit dynamic central)

La tabla `units_dynamic_central`: `code`, `name`, `type`, `father_code`, `value1`, `value2`, `description`, `country_iso_code`, `metadata`.

- **Tipos.** Los tipos válidos son los que **declaran los módulos encendidos** (`udcLists`, con el nombre de la lista y sus primeras opciones, o `udcTypes`, solo el tipo) (pagos declara `REFUND_REASON`; facturación no declara ninguno: sus motivos de cancelación son la lista fija `CANCEL_REASONS`, que se lee de `GET /app/capabilities`) más `UDC.TYPES` de la configuración (`CATEGORY`, `REGION`, `REASON` en el ejemplo). Un tipo de un módulo apagado desaparece de `GET /udc/types`, y crear una fila de ese tipo da un 400. Los nombres deben cumplir `^[A-Za-z][A-Za-z0-9_]{0,99}$`.
- **Caché.** `GET /udc/get_all` guarda sus respuestas (las filas y su conteo, para cada filtro y página) en el espacio de caché `udc` durante `UDC.CACHE_SECONDS` (por defecto `300`; `0` apaga la caché). Cada alta, edición o borrado quita la etiqueta `udc` **después de confirmar (commit)** y mueve el sello `cache:udc`, así los otros procesos de un clúster también olvidan su copia (`tenshi_cache_versions`; con Redis la memoria es compartida y el sello no hace falta). Las lecturas dentro de una transacción nunca usan la caché, así ven sus propios cambios. Mira [Caché](cache.md), el [ADR 0010](../adr/0010-cache-store-abstraction.md) y el [ADR 0015](../adr/0015-cross-process-invalidation-stamps.md).
- **Rutas** (rol del módulo `UNIT_DYNAMIC_CENTRAL`, administrador): `GET /udc/types`, `GET /udc/lists`, `get`, `get_all`, `POST add`, `PUT edit`, `PUT order`, `DELETE delete`, y las rutas masivas `add_multiple` y `edit_multiple_by_ids`. Los borrados son lógicos (`is_deleted`). `GET /udc/options?type=` es para cualquier sesión: solo responde una lista que usa un campo de un formulario.

#### Una lista para un campo de un formulario

Un campo de una tabla puede tomar sus opciones de una lista (`kind:list=PET_KIND` en [el generador](../core/modules-and-generator.md#fechas-y-campos-con-valores-fijos)). Son tres piezas:

1. **El módulo dice la lista**, con su nombre para la gente y las opciones con las que empieza:

   ```ts
   defineModule({
       name: "pets",
       dependsOn: ["udc"],
       udcLists: [{
           type: "PET_KIND",
           texts: { en: { name: "Kinds of pet" }, es: { name: "Tipos de mascota" } },
           items: [{ name: "Dog", translations: { es: { name: "Perro" } } }, { name: "Cat", translations: { es: { name: "Gato" } } }],
       }],
   });
   ```

2. **La entidad conecta el campo**: `static readonly choices = { kind: udcList("PET_KIND") };`. Desde ahí un valor que no está en la lista es un `400`, y el contrato dice `x-list`.
3. **Quien maneja el SaaS la edita** en la pantalla de las listas de la web (Plataforma › Listas), sin una versión nueva: agrega una opción, la renombra en cada idioma, las ordena, quita una.

Qué esperar:

- Las opciones iniciales se escriben una sola vez, la primera vez que la lista está vacía. Una opción que una persona quitó no vuelve sola.
- **Renombrar cambia el nombre en todas partes**, porque las filas guardan el código.
- **Quitar una opción no daña las filas que la tienen**: siguen mostrando su nombre, y se pueden guardar otra vez con ella. El formulario solo deja de ofrecerla. Agregar el mismo nombre la trae de vuelta.
- Una lista es de todo el SaaS, no de una empresa. Las opciones de cada empresa son una tabla con `--tenant`.

## 4. Por qué se hizo así

- **Decisión:** un interruptor por módulo (`MODULES`) y un archivo que se aplica solo, en lugar de variables de entorno por función y un reinicio por cada cambio. La declaración del módulo es la única fuente de verdad para rutas, permisos, jobs, tipos de UDC y acciones auditadas ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)).
- **Alternativa descartada:** un servicio de feature flags en una base de datos con una pantalla de administración. Es más flexible, pero es una cosa más que ejecutar y proteger. Un archivo JSON bajo control de versiones, revisado en un pull request y aplicado en 2 segundos, alcanza para la mayoría de las apps. El precio: los flags cambian con cada despliegue del archivo, no con un clic, y el clúster necesita el mismo archivo en cada máquina.
- **Despliegue gradual por porcentaje con un hash**, no con una asignación guardada: sin tabla, estable por persona, distinto por flag.
- **Costo aceptado de la recarga en caliente:** dos comportamientos en un mismo proceso, valores viejos y nuevos, durante unos milisegundos; y las claves que piden reinicio son una lista que alguien debe mantener cuando una clave nueva se lee solo al arrancar.
- **Caché de UDC con sellos:** una lista UDC se lee mucho más de lo que cambia, así que se guarda en caché. El sello en la base de datos cuesta una consulta pequeña por cada lectura de los sellos, y le da a un clúster una invalidación correcta sin Redis ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)).
- **`/health` y `/ready` son distintos** a propósito: reiniciar un proceso porque la base de datos está caída no ayudaría (eso es «liveness», que el proceso está vivo), pero enviarle tráfico fallaría (eso es «readiness», que está listo para atender).

## 5. Qué protege

- **Una mala edición no puede matar el servidor:** un archivo roto, parcial o inseguro se rechaza y la configuración anterior se queda.
- **Secretos:** el registro de la recarga y la fila de auditoría guardan nombres de claves, nunca valores. Los secretos vienen de variables de entorno (`TENSHI_*`), que se vuelven a aplicar sobre el archivo nuevo.
- **Dependencias:** no puedes apagar un módulo que otro módulo necesita.
- **Sin pérdida de datos oculta:** apagar un módulo nunca borra sus tablas.
- **Despliegues sin caída:** `/ready` pasa a 503 primero mientras se cierra.
- **Listas desactualizadas:** la caché de UDC se vacía después de confirmar (nunca antes: un lector podría guardar la fila vieja) y en todos los procesos.
- **Preferencias:** una clave que no está registrada, o un valor incorrecto, se rechaza; toda la actualización es atómica.
- **Queda en tus manos:** una entrada de `FEATURE_FLAGS` no es un permiso: revisa siempre el rol también en el servidor.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/ConfigReload.test.ts` | `parseCandidate refuses broken JSON without showing the values, non-objects, missing sections and keys`; `changedKeys lists dotted keys (added, removed, changed), never values`; `restartKeysOf keeps the keys read only at start`; `keeps the configuration in use when the file is broken or removes a section`; `watchForChanges applies a saved file by itself, and says why a broken one is not taken`. |
| `test/e2e/HotReload.e2e.test.ts` | `A1 modules: one turned off answers 404 at once and works again when it is on; one that others need is never turned off`; `A1 modules: turning on a module this process did not load at start needs a restart, and the log says so`; `a key that needs a restart is applied to the object and named in the log (never its value)`; `a broken configuration file is not taken: the one in use stays and the log says why`. |
| `test/unit/FeaturesAndPreferences.test.ts` | `the rollout bucket is fixed per flag and user, and spreads users evenly`; `ENABLED, USERS, ROLES, PERCENTAGE and the plan decide`; `requireFeature: a switch of the configuration, or a flag of the user; off = 404 with a message`; `checks each type and names the key in the problem`. |
| `test/e2e/PlatformAdmin.e2e.test.ts` | `preferences: the defaults, a change checked key by key (all or nothing), null back to the default`; `GET /features: the flags of the user (roles, users, percentage) and the features of its plan`. |
| `test/e2e/Platform.e2e.test.ts` | `GET /health (liveness, no database) and GET /ready (database ping) need no JWT nor API key`; `while shutting down /ready answers 503 and the pool is closed at the end`. |
| `test/e2e/ModulesReview.e2e.test.ts` | `udc: the types come from the modules and UDC.TYPES (checked on create and edit), metadata is a JSON object`. |
| `test/e2e/Cache.e2e.test.ts` | `the lists of the UDC are served from the cache, and every change shows at once`. |
| `test/e2e/EmailOperations.e2e.test.ts` | `describes each feature flag in words, without the ids of the people`. |
| `test/unit/EmailOperations.test.ts` | `feature flags described for people`. |

## 7. Para entrevistas

**P:** ¿Cuál es la diferencia entre «liveness» y «readiness»?
**R:** «Liveness» (`/health`) dice que el proceso está corriendo; si falla, el orquestador lo reinicia. «Readiness» (`/ready`) dice que puede atender tráfico ahora (la base de datos responde y no se está cerrando); si falla, el balanceador deja de enviarle peticiones pero no reinicia el proceso. En Tenshi `/ready` también responde 503 mientras el servidor se cierra.

**P:** ¿Cómo puede cambiar la configuración sin reiniciar, y qué puede salir mal?
**R:** El servidor vigila el archivo, lo valida (JSON, secciones y claves obligatorias, protección de producción, reglas de módulos) y escribe los valores nuevos en los objetos que ya están en uso. Si algo falla, la configuración anterior se queda. Lo que puede salir mal: los valores que se leen una sola vez al arrancar (puerto, base de datos, planificador) no cambian hasta un reinicio, así que Tenshi mantiene una lista de claves que piden reinicio y lo dice en el registro.

**P:** ¿Cómo harías un despliegue gradual de una función?
**R:** Un flag por porcentaje con un grupo estable: aplicar un hash a `flag:userId` para obtener un número de 0 a 99.99 y compararlo con el porcentaje. La misma persona siempre recibe la misma respuesta, subir el porcentaje solo agrega personas, y no necesita almacenamiento.

**P:** ¿Por qué guardar en caché una lista pequeña, y cómo se mantiene correcta la caché en un clúster?
**R:** La lista se lee mucho más de lo que se escribe. El repositorio invalida su etiqueta después de confirmar y sube un sello de versión guardado en la base de datos; cada otro proceso lee los sellos y vacía su copia. Las lecturas dentro de una transacción se saltan la caché para ver sus propias escrituras.

**P:** ¿Por qué validar una clave de preferencia contra un registro en lugar de guardar cualquier JSON?
**R:** Si no, la API sería un almacenamiento libre que cualquiera puede llenar, y el front end no podría conocer los valores permitidos. Un registro da tipos, valores por defecto y validación, y la app puede agregar sus propias claves.

## 8. Pruébalo tú

Ejecuta las pruebas unitarias de la recarga en caliente y de los feature flags (no hace falta base de datos):

```bash
npx jest test/unit/ConfigReload.test.ts test/unit/FeaturesAndPreferences.test.ts --coverage=false
```

Deberías ver pasar 21 pruebas. Mira `the rollout bucket is fixed per flag and user, and spreads users evenly`, luego abre `tenshi/features/FeatureFlags.ts` y cambia en tu cabeza la regla del porcentaje: ¿qué les pasa a las personas que ya tenían la función encendida cuando pasas de 20 a 30 por ciento?

---
**Anterior:** [Idiomas (i18n)](i18n.md) · **Siguiente:** [Ruta de aprendizaje](../LEARNING-PATH.md) · **Índice:** [Índice de la documentación](../README.md)
