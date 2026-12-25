# Cola y trabajos

> **Módulos cubiertos:** `queue`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 13 min
> English: [original](../../en/modules/queue-and-jobs.md)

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

Algunos trabajos no deberían ejecutarse dentro de la petición HTTP: enviar un correo, llamar a un proveedor de pagos, entregar un webhook. Si el proceso se detiene a la mitad, ese trabajo no debe perderse, y si falla debería intentarse otra vez más tarde.

El módulo `queue` es una **cola de trabajos (jobs) durable** que vive en la tabla `jobs` de tu propia base de datos (sin Redis, sin broker). Tiene **reintentos con backoff**, un **lease** (reserva con tiempo límite) para que un worker muerto no bloquee un job, y una API de administración para ver y reintentar los jobs que fallaron. Junto a ella, Tenshi tiene **cron jobs** (`registerJob`, o `jobs:` en `defineModule`) para el trabajo que corre según un horario.

## 2. Un ejemplo pequeño y completo

Registra un handler una sola vez cuando arranca la aplicación y encola jobs desde cualquier lugar.

```ts
import { jobQueue } from "@TenshiJS/queue/JobQueue";
import { PermanentJobError } from "@TenshiJS/queue/JobErrors";

// una vez, al arrancar (un módulo lo hace con `queueHandlers` de defineModule)
jobQueue.register("invoice.send", async (payload, job) => {
    const invoice = await invoices.findById(payload.invoiceId);
    if (!invoice) throw new PermanentJobError(`invoice ${payload.invoiceId} does not exist`); // sin reintentos
    await mailer.send(invoice);             // si esto lanza un error, el job se reintenta con backoff
}, { maxAttempts: 3 });

// desde cualquier lugar: la idempotency key hace que un doble clic cree un solo job
const { id, created } = await jobQueue.enqueue("invoice.send",
    { invoiceId: 42 }, { idempotencyKey: "invoice-42-email" });
```

Si encolas la misma llave dos veces, obtienes el mismo job. Este es el resultado real de las dos llamadas:

```json
{ "first": { "id": 4000, "created": true }, "again": { "id": 4000, "created": false } }
```

El administrador vigila el job con `GET /jobs/:id` (módulo de permisos `JOB`; el rol de administrador lo tiene).

```bash
curl http://localhost:3000/jobs/4000 \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}"
```

**Justo después de `enqueue`** (nadie lo ha tomado todavía):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 4000,
    "queue": "default",
    "type": "invoice.send",
    "status": "pending",
    "attempts": 0,
    "max_attempts": 3,
    "run_at": "2026-11-30T00:10:35.000Z",
    "locked_by": null,
    "locked_until": null,
    "last_error": null,
    "idempotency_key": "invoice-42-email",
    "payload": { "invoiceId": 42, "email": "ana@example.com" },
    "created_date": "2026-11-30T00:10:35.000Z",
    "updated_date": "2026-11-30T00:10:35.000Z",
    "finished_at": null
  },
  "info": "Get Entry Successful"
}
```

**Después de que el primer intento lanzó un error** `the provider answered 503`: el job queda `failed` y espera su próximo intento.

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 4000, "queue": "default", "type": "invoice.send",
    "status": "failed",
    "attempts": 1,
    "max_attempts": 3,
    "run_at": "2026-11-30T00:10:35.000Z",
    "locked_by": "<host>:<pid>:<random>",
    "locked_until": null,
    "last_error": "the provider answered 503",
    "idempotency_key": "invoice-42-email",
    "payload": { "invoiceId": 42, "email": "ana@example.com" },
    "finished_at": null
  },
  "info": "Get Entry Successful"
}
```

(Aquí se omiten `created_date` y `updated_date` para abreviar.) El segundo intento funciona: `"status": "succeeded"`, `"attempts": 2`, `"last_error": null` y `finished_at` queda con valor.

**Un job que nunca podrá funcionar.** El handler lanzó `PermanentJobError`, así que el job pasó directo a `dead` después de 1 intento, y el campo sensible del payload aparece enmascarado en la respuesta:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 4002, "queue": "default", "type": "invoice.send",
    "status": "dead",
    "attempts": 1,
    "max_attempts": 5,
    "last_error": "invoice 42 does not exist",
    "payload": { "invoiceId": 42, "password": "***" },
    "finished_at": "2026-11-30T00:10:35.000Z"
  },
  "info": "Get Entry Successful"
}
```

Después de arreglar la causa, el administrador lo ejecuta otra vez con `POST /jobs/4002/retry`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 4002, "type": "invoice.send",
    "status": "pending",
    "attempts": 0,
    "max_attempts": 5,
    "last_error": "invoice 42 does not exist",
    "finished_at": null
  },
  "info": "The job will run again from its first attempt"
}
```

| Campo | Significado |
|---|---|
| `type` | El nombre del handler que lo ejecuta (`jobQueue.register(type, ...)`). |
| `status` | `pending`, `running`, `failed` (se reintentará), `succeeded`, `dead` (se rindió), `canceled`. |
| `attempts` / `max_attempts` | Intentos hechos / permitidos antes de `dead` (`QUEUE.MAX_ATTEMPTS`, 5, a menos que el job indique otro número). |
| `run_at` | No antes de este momento (avanza después de un fallo: el backoff). |
| `locked_by` / `locked_until` | El worker que tiene el job y cuándo termina su **lease**. |
| `last_error` | El texto del último error, corto y con los secretos enmascarados. |
| `idempotency_key` | La misma llave da el mismo job. |
| `payload` | El JSON que recibe el handler; los campos sensibles (`AUDIT.MASK_FIELDS`) se muestran como `***`. |

La ruta de lista es `GET /jobs?status=&type=&queue=&from=&to=&page=&size=`; responde `data: [...]` más `pagination: { total, page, size, total_pages }`. `POST /jobs/:id/cancel` impide que un job pendiente se ejecute alguna vez.

| Ruta | Permiso | Qué hace |
|---|---|---|
| `GET /jobs` | `JOB.GET_ALL` | Lista y filtra. |
| `GET /jobs/:id` | `JOB.GET_BY_ID` | Un job con su último error. |
| `POST /jobs/:id/retry` | `JOB.UPDATE` | Un job `dead` se ejecuta otra vez desde el intento 1. |
| `POST /jobs/:id/cancel` | `JOB.UPDATE` | Un job `pending` nunca se ejecuta. |

**Mis tareas, en palabras (fase 4).** Un job que una persona pidió (una importación, una exportación, un reporte) puede decir quién lo inició y darse un título. Entonces es una **tarea** de esa persona:

```ts
await jobQueue.enqueue("tenshi:csv-import", { importId: 344 }, {
    startedBy: { userId: user.id, organizationId: tenantId },   // null outside a company
    title: "customers.csv",
});
```

`GET /me/jobs?state=&page=&size=` (cualquier persona con sesión, sin permiso extra) lista solo las tareas que esa persona inició, en la empresa de la sesión, las más nuevas primero. Nunca los jobs del sistema (correos, webhooks) y nunca los de otras personas. Cada tarea va en palabras:

```json
{
  "id": 81, "kind": "import", "title": "customers.csv", "state": "done", "retrying": false, "reason": null,
  "result": { "rows": 123, "added": 120, "failed": 3 }, "link": { "kind": "import", "id": 12 },
  "created_date": "2026-12-20T15:00:00.000Z", "finished_at": "2026-12-20T15:00:09.000Z"
}
```

| `state` | Desde la cola |
|---|---|
| `waiting` | `pending`, o `failed` e intentando otra vez (`retrying: true`) |
| `working` | `running` |
| `done` | `succeeded` |
| `failed` | `dead`, o `succeeded` cuando el trabajo dice que falló (una importación que no pudo leer su archivo); `reason` está en palabras sobre las que una persona puede actuar, o es `null` cuando la cola solo conoce un error técnico |
| `canceled` | `canceled` |

La lista de administración `GET /jobs` recibe `state` (las mismas palabras) y `organization_id`, y cada job también dice quién lo inició (`started_by`, un nombre) y en qué empresa (`organization`). Es una ruta de la plataforma: el admin de una empresa recibe 403.

## 3. Cómo funciona por dentro

```mermaid
flowchart LR
    A[enqueue] -->|INSERT, llave de idempotencia| T[(tabla jobs)]
    W[JobWorker consulta] -->|SELECT ... FOR UPDATE SKIP LOCKED| T
    W -->|lease: locked_until = ahora + LEASE_SECONDS| H[handler]
    H -->|ok| S[succeeded]
    H -->|lanza un error| R{¿quedan intentos?}
    R -->|sí| F[failed, run_at = ahora + backoff]
    R -->|no, o PermanentJobError| D[dead + fila en el log]
    F --> W
    D -->|POST /jobs/:id/retry| T
```

1. **Encolar.** `jobQueue.enqueue(type, payload, options)` inserta una fila. Opciones: `runAt` o `delayMs` (no antes de), `idempotencyKey`, `maxAttempts`, el nombre de `queue` y `manager`. Con `manager` el job se escribe **dentro de tu transacción**: solo existe si la transacción se confirma ([ADR 0009](../adr/0009-ambient-transactions-and-savepoints.md)).
2. **Tomar.** Cada proceso corre un `JobWorker` (se inicia después de que la aplicación empieza a escuchar). Cada `QUEUE.POLL_INTERVAL_MS` toma hasta `QUEUE.CONCURRENCY` jobs con `SELECT ... FOR UPDATE SKIP LOCKED`: una fila bloqueada se salta, así que dos workers (incluso en dos procesos) nunca toman el mismo job. Solo toma los **tipos registrados en su propio proceso**, y solo mientras el módulo que los registró esté activado.
3. **Lease.** Un job tomado recibe `locked_by` y `locked_until = now + QUEUE.LEASE_SECONDS`. Mientras el handler corre, el worker extiende el lease cada medio lease (un latido, o heartbeat). Si el proceso muere, el lease termina y otro worker vuelve a tomar un job que sigue marcado como `running`. Cada actualización de un job revisa `locked_by`, así que un worker que perdió su lease no puede sobrescribir el resultado del nuevo dueño.
4. **Ejecutar.** El handler recibe `(payload, context)`; `context` tiene `jobId`, `type`, `attempt`, `maxAttempts` e `isLastAttempt`.
5. **Fallar.** Cualquier error lanzado significa un reintento en `now + backoff`, donde el backoff es exponencial con jitter: `base * 2^(attempt-1)`, con tope en `QUEUE.BACKOFF_MAX_MS`, mitad fija y mitad aleatoria (así muchos jobs que fallan juntos no reintentan juntos). Después del último intento, o con `PermanentJobError`, el job queda `dead` y se escribe una línea en la tabla de logs.
6. **Detener.** En un apagado ordenado el worker no toma jobs nuevos y espera a los que están en curso; un job que sigue corriendo al llegar al timeout conserva su lease y se vuelve a tomar cuando este termina (nunca se pierde).

**Cron jobs (otra herramienta).** `registerJob({ name, cron, handler })` (`tenshi/jobs/JobScheduler.ts`) ejecuta una función según un horario usando `node-cron`:

- una ejecución nunca se solapa con la anterior del mismo job (se salta y se registra);
- un error nunca detiene al programador, y cada ejecución se registra con su duración;
- en un clúster de PM2 solo el primer proceso (instancia 0) ejecuta los cron jobs, a menos que el job diga `everyInstance: true`;
- **entre máquinas**, cada corrida de un job que no es `everyInstance` toma primero un candado en la base de datos (`GET_LOCK('tenshi_job_<nombre>:<base>', 0)`, mira la sección 3.2): si otra máquina lo tiene, la corrida se salta (una línea en debug) y no se pierde nada, porque la otra máquina lo está corriendo;
- un módulo declara los suyos con `jobs: [{ name, cron, handler }]` en `defineModule`, y solo corren mientras el módulo está activado. Ejemplos: `tenshi:purge-jobs` (diario 03:50, borra los jobs terminados viejos), `tenshi:credits` (cada 5 minutos).

Regla práctica: **cron** dice *cuándo*; la **cola** dice *haz esto y no lo pierdas*. Un cron job muchas veces solo encola jobs.

**Quién usa la cola.** Los correos con `EMAIL.USE_QUEUE`, los [webhooks](webhooks.md) salientes, los eventos de pagos y los suscriptores durables del bus de eventos (`bus.onDurable(event, handler)` escribe el evento como un job `event:<name>`). Las cargas de archivos la usan para checksums, importaciones de CSV y extracción de texto ([uploads](uploads.md)).

**Configuración** (mira [CONFIGURATION](../CONFIGURATION.md); todo se recarga en caliente):

| Clave | Por defecto | Significado |
|---|---|---|
| `MODULES.queue` | `true` | Apagado: el worker queda inactivo, los jobs esperan en la tabla y no se pierde nada. |
| `QUEUE.CONCURRENCY` | `2` | Jobs que corren al mismo tiempo por proceso. |
| `QUEUE.POLL_INTERVAL_MS` | `1000` | Tiempo entre consultas (menos cuando hay más trabajo). |
| `QUEUE.LEASE_SECONDS` | `60` | Lease de un job tomado. |
| `QUEUE.MAX_ATTEMPTS` | `5` | Intentos por defecto antes de `dead`. |
| `QUEUE.BACKOFF_BASE_MS` / `BACKOFF_MAX_MS` | `2000` / `3600000` | Primera espera y tope del backoff. |
| `QUEUE.RETENTION_DAYS` / `DEAD_RETENTION_DAYS` | `7` / `30` | Cuánto tiempo se quedan los jobs terminados y los muertos (0 los conserva). |
| `JOBS.ENABLED`, `JOBS.TIMEZONE` | `true`, `"UTC"` | Cron jobs activados o apagados y su zona horaria. |


### 3.1 Un ritmo que es un ajuste (2.1i)

El `cron` de un job (`registerJob`, `ModuleJob`) puede ser una **función** que responde la expresión. El planificador la llama al programar el job y otra vez cada vez que se recarga la configuración (`config.changed`): si la expresión cambió, reemplaza la tarea, sin reiniciar y sin cortar una corrida en curso; una expresión inválida deja la que estaba. `cronEveryMinutes(n)` (`tenshi/jobs/JobInterval.ts`) convierte "cada n minutos" en una expresión; solo existen los ritmos que dividen una hora o un día en partes iguales (1, 2, 3, 5, 10, 15, 20, 30 minutos; 1, 2, 3, 4, 6, 8, 12, 24 horas) y otro número se redondea hacia abajo. `tenshi:subscriptions` lo usa con `PLANS.MAINTENANCE_INTERVAL_MINUTES` (60 por defecto). `JOBS.ENABLED` y `JOBS.TIMEZONE` siguen necesitando reinicio. Un job cuyo ritmo puede cambiar debe trabajar **por fecha de vencimiento** (comparar fechas guardadas con `ahora`, reclamar el trabajo con un `UPDATE`), nunca por "cuándo corrí la última vez".

### 3.2 Dos máquinas, una sola corrida (2.1m)

Cada máquina de un despliegue programa los cron jobs (en cada una, el primer proceso de su clúster de PM2). Sin más, dos máquinas correrían las renovaciones de las suscripciones al mismo tiempo. `tenshi/jobs/JobLock.ts` lo evita:

- antes del handler, la corrida toma `GET_LOCK('tenshi_job_<nombre>:<base>', 0)` (el nombre se acorta con un hash cuando no cabe en los 64 caracteres que aceptan MySQL y MariaDB; la base va en el nombre para que dos proyectos en un mismo servidor nunca se bloqueen). El mismo mecanismo ya protege las migraciones y las semillas de los roles;
- espera 0: si otra máquina tiene el candado, esta corrida se **salta** al instante (nunca se encola ni espera) y el motivo queda en debug;
- el candado pertenece a su conexión, así que se toma y se suelta en la misma (una conexión que se guarda durante la corrida). Se suelta siempre, también cuando el job falla, y el servidor lo suelta solo si la conexión muere;
- los jobs `everyInstance: true` no toman candado (están hechos para correr en cada proceso, por ejemplo para refrescar una caché local);
- **otros motores.** PostgreSQL, SQLite, SQL Server y Oracle no tienen `GET_LOCK`: ahí el job corre sin candado, como antes de la 2.1m; corre los cron jobs en una sola máquina (pon `JOBS.ENABLED=false` en las demás). Lo mismo pasa mientras la base no está conectada (pruebas unitarias): no se toma candado.

Un candado es una protección, no la regla que hace seguro a un job: el job debe seguir trabajando **por fecha de vencimiento** y reclamar su trabajo con un `UPDATE` (mira 3.1), porque una conexión que muere en medio de una corrida suelta su candado y otra máquina puede empezar el mismo job. La prueba de integración `JobLock` corre el job de suscripciones en dos máquinas (dos conexiones a una base) sobre una renovación vencida: un cobro, un periodo nuevo, un evento `subscription.renewed`.

### 3.3 Tareas en palabras: quién la inició y cómo terminó (fase 4)

`jobs` tiene cuatro columnas más: `user_id`, `organization_id` y `title` (las escribe `enqueue` con `startedBy` y `title`), y `outcome`. Un módulo dice qué son sus jobs con `registerTaskKind(type, { kind, outcome })` (`tenshi/queue/TaskKinds.ts`): el tipo (`import`, `export`, `report`) y, si quiere, una función que lee lo que el trabajo dio de verdad. La cola solo sabe que un handler terminó sin lanzar un error; una importación puede terminar bien y aun así haber fallado por completo. Por eso, cuando el worker completa un job, pregunta su resultado una vez y guarda `failed` en `jobs.outcome`: el filtro `state=failed` la encuentra, y `/me/jobs` muestra su motivo. El resultado de una importación lee la importación solo cuando pertenece a la misma persona y empresa que el job.

## 4. Por qué se hizo así

**Decisión: la cola es una tabla en la misma base de datos.** Sin infraestructura nueva, los jobs sobreviven a los reinicios, todos los procesos de un clúster los comparten, y un job se puede escribir en la **misma transacción** que los datos a los que pertenece (así nunca encolas un correo para un pedido que se revirtió).

- *Descartado:* Redis/BullMQ o un broker. Mejor rendimiento, pero un servicio más que mantener para cada usuario del framework, y sin transacción compartida con tus datos.
- *Costo aceptado:* consultar la base de datos periódicamente (1 s por defecto) y un límite de rendimiento que está bien para correos, webhooks y eventos de pagos, pero no para millones de jobs por minuto.

**Decisión: entrega al-menos-una-vez, los handlers deben ser idempotentes.** Un worker puede morir después de hacer el trabajo y antes de decir «listo», así que un job puede ejecutarse dos veces. Exactamente-una-vez no es posible en general; Tenshi hace seguras las repeticiones pidiendo que los handlers revisen «¿ya está hecho?» y pasando idempotency keys a los proveedores.

**Decisión: `PermanentJobError`.** Reintentar un job cuya fila fue borrada solo gasta intentos y retrasa la alerta. El handler dice «no reintentar».

**Decisión: un estado `dead` visible con reintento manual**, en vez de descartar los fallos: una persona puede arreglar la causa y presionar reintentar; el motivo queda en `last_error` y en los logs.

**Decisión: el programador de cron es aparte, solo corre en la instancia 0 de cada máquina y usa un candado en la base entre máquinas.** Si no, cada proceso de PM2 ejecutaría el mismo job nocturno y dos máquinas la misma renovación. El costo es que, si la instancia 0 está caída, los cron jobs se pausan hasta que vuelva (la otra máquina sí los corre), y el candado necesita un motor con `GET_LOCK` (MySQL y MariaDB).

## 5. Qué protege

- **Trabajo perdido:** el job es una fila de la base de datos que sobrevive a reinicios y caídas; el lease deja que otro worker termine lo que empezó uno muerto.
- **Trabajo duplicado (concurrencia):** `FOR UPDATE SKIP LOCKED` + revisión del dueño en cada actualización. La prueba de integración corre dos workers sobre 40 jobs y cada job se ejecuta exactamente una vez.
- **Jobs duplicados:** la idempotency key es única; un segundo `enqueue` devuelve el primer job (`created: false`).
- **Tormentas de reintentos:** backoff exponencial con jitter, con tope.
- **Jobs venenosos:** un límite de intentos, `PermanentJobError` y el estado `dead`.
- **Fuga de datos:** el payload que muestra la API de administración enmascara los campos sensibles; los textos de error son cortos y están enmascarados; no pongas contraseñas ni tokens en un payload (solo ids y datos pequeños).
- **Jobs fantasma:** un job cuyo módulo está apagado no se toma, y espera en vez de fallar con «no handler».
- **Ejecuciones de cron solapadas y ejecuciones de cron dobles en un clúster.**
- **Tareas de otras personas y empresas (fase 4):** `/me/jobs` filtra por la persona y la empresa de la sesión, y la lista de administración es solo para la plataforma. `test/e2e/FilesImportsTasksMulti.e2e.test.ts` prueba que una empresa nunca ve las tareas de otra.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/QueueBasics.test.ts` | `describe('backoff: exponential with jitter, capped')`; `runs a job and marks it succeeded; a failure is retried with backoff until it works`; `the last failed attempt, a PermanentJobError and a type without handler make the job dead`; `stop() answers false when a job is still running at the timeout`. |
| `test/integration/JobQueue.test.ts` | `writes a job once per idempotency key, and only when the transaction of the caller commits`; `a claimed job belongs to one worker until its lease ends; then another worker takes it`; `two workers of two processes take 40 jobs at the same time: each job runs exactly once`. |
| `test/unit/JobScheduler.test.ts` | `never overlaps two runs of the same job, and an error never escapes`; `schedules only in the first process of a cluster unless the job runs everywhere`. |
| `test/e2e/PlatformAdmin.e2e.test.ts` | Las rutas `/jobs`: 403 para un cliente, 400 para un filtro inválido, 404 para un id desconocido. |
| `test/unit/ImportsAndTasks.test.ts` | `describe('the tasks in words')`: `turns the statuses of the queue into five states`; `the work speaks once the queue ran it: an import that failed as a whole is failed, with its reason`; `keeps the failed outcome the worker saw, so the filter "failed" finds it`. |
| `test/e2e/FilesImportsTasksMulti.e2e.test.ts` | `My tasks: the person sees what they started, in words, and nobody else does`; `an import that fails as a whole says why in My tasks`; `the super admin sees every task with who started it and where, and the storage of the platform`. |

## 7. Para entrevistas

**P:** ¿Cómo evitan dos workers tomar el mismo job?
**R:** La toma es un `SELECT ... FOR UPDATE SKIP LOCKED` dentro de una transacción que también marca el job como `running` con un dueño y un lease. Una fila bloqueada por otro worker se salta. Una prueba de integración corre dos workers sobre 40 jobs y comprueba que cada uno se ejecutó una vez.

**P:** ¿Qué pasa si un worker se cae a la mitad de un job?
**R:** Su lease (`locked_until`) vence y otro worker vuelve a tomar el job. Eso significa que un job puede ejecutarse dos veces, así que los handlers deben ser idempotentes. Esto es entrega «al-menos-una-vez».

**P:** ¿Por qué backoff con jitter?
**R:** El backoff exponencial le da tiempo de recuperarse a un servicio que está fallando. El jitter (una mitad aleatoria de la espera) reparte los reintentos para que mil jobs que fallaron juntos no vuelvan a golpear al servicio en el mismo instante.

**P:** ¿Cron job o job de la cola: cómo eliges?
**R:** Cron responde «ejecuta esto a las 03:50». La cola responde «haz esto pronto y nunca lo pierdas, reintenta si falla». Tenshi corre la limpieza nocturna como un cron job y envía los correos y los webhooks por la cola.

**P:** ¿Por qué encolar dentro de la transacción?
**R:** Si el job se escribe con la misma transacción que los datos, solo existe si los datos se confirmaron. Si no, podrías enviarle un correo a un cliente sobre un pedido que se revirtió.

## 8. Pruébalo tú

Corre las pruebas unitarias de la cola (no necesitas base de datos) y la prueba de integración (necesita la base de datos de pruebas, mira [TESTING](../TESTING.md)):

```bash
npx jest test/unit/QueueBasics.test.ts
npx jest test/integration/JobQueue.test.ts --runInBand
```

En el archivo unitario busca `a failure is retried with backoff until it works`: muestra cómo crece `attempts` y el `succeeded` final. En el archivo de integración busca `two workers of two processes take 40 jobs at the same time: each job runs exactly once` y mira cómo comprueba que ningún job se ejecutó dos veces. Para ver la API de administración, arranca la aplicación, llama a `GET /jobs?status=dead` con un token de administrador y, si hay un job muerto, a `POST /jobs/:id/retry`.

---
**Anterior:** [Caché](cache.md) · **Siguiente:** [IA y agentes](ai-and-agents.md) · **Índice:** [Índice de la documentación](../README.md)
