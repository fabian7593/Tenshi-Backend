# Programados: tareas y tableros que corren solos

> **Módulos cubiertos:** `schedules`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 10 min
> English: [original](../../en/modules/schedules.md)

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

«Todos los días a las 6 p. m., resume lo que está pendiente.» «Los lunes, mándame el tablero del equipo.» La persona ya tiene la tarea y el tablero; el módulo `schedules` (3.1.26) los abre a la hora que diga.

Hace **lo mismo que haría la persona al tocar la tarjeta en ese momento**, y nada más:

| Qué se programa | Qué pasa a su hora | Dónde queda el resultado |
|---|---|---|
| Una **tarea de la IA** ([Tareas en tarjetas](ai-and-agents.md)) | La pregunta va al chat con los espacios que llenó la persona | Una conversación, como cualquier otra |
| Un **tablero** ([Reportes](reports.md)) | Se pregunta otra vez, con los datos de hoy | Un aviso con su enlace; también un archivo de Excel, PDF o PowerPoint por correo |

Cada persona programa **para sí misma**. Lo programado es de una persona en una empresa, y nadie más lo ve, ni siquiera el dueño.

**Un cambio sigue esperando a una persona.** Si una tarea quiere hacer algo en la aplicación (invitar a alguien, borrar algo), la IA lo prepara y se detiene. A la persona le llega un aviso, abre la conversación y lo aprueba o lo rechaza.

## 2. Un ejemplo pequeño y completo

«Escríbeme el correo de la semana, los lunes y los viernes a las 6 p. m., en Costa Rica»:

```bash
curl -X POST http://localhost:3000/schedules \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "kind": "task", "target_id": "write-email",
        "options": { "values": { "recipient": "the team", "topic": "what we did this week" } },
        "frequency": "weekly", "days": [1, 5], "time": "18:00", "time_zone": "America/Costa_Rica",
        "max_credits": 40, "email": true }'
```

```json
{
  "data": {
    "id": "3", "kind": "task", "title": "Write an email",
    "frequency": "weekly", "days": [1, 5], "time": "18:00", "time_zone": "America/Costa_Rica",
    "max_credits": 40, "email": true, "active": true, "off_reason": null,
    "next_run_at": "2026-12-19T00:00:00.000Z",
    "last": null
  }
}
```

Las partes de lo programado:

| Parte | Qué dice | Ejemplo |
|---|---|---|
| `kind`, `target_id` | Qué corre: `task` con el id de la tarea, `dashboard` con el id del tablero | `"dashboard"`, `"7"` |
| `options` | De una tarea: `values` (sus espacios) y `tier`. De un tablero: `period` (o `from` y `to`) y `file` (`xlsx`, `pdf`, `pptx`) | `{ "period": "last_45_days", "file": "pdf" }` |
| `frequency`, `days` | `daily`; `weekly` con uno o más días, del 1 (lunes) al 7 (domingo); `monthly` con un día, del 1 al 31 | `"monthly"`, `[31]` |
| `time`, `time_zone` | La hora en el reloj de ese lugar | `"18:00"`, `"America/Costa_Rica"` |
| `max_credits` | Cuántos créditos puede usar como máximo **cada vez**. Solo para lo que gasta | `40` |
| `email` | Avisarme también por correo. En la aplicación, siempre | `true` |

Detalles fáciles de pasar por alto:

- **El 31 de un mes de 30 días es el 30.** En febrero es el 28 o el 29, y en marzo vuelve a ser el 31.
- **La hora es la del reloj, no la de UTC.** Cuando un país cambia la hora, las 18:00 siguen siendo las 18:00.
- **Lo que está mal se dice ahora**, no a las 6 p. m.: un espacio sin su valor responde `400` con su campo, y una tarea que la persona no puede ver responde `404`.

## 3. Cómo funciona por dentro

```mermaid
flowchart LR
    C[Cada minuto<br/>runDueSchedules] -->|lo toma y lo pasa<br/>a su próxima hora| J[(Cola)]
    J --> W[handleScheduleRun]
    W --> P[¿Quién es esta persona ahora?<br/>rol, empresa, permiso]
    P --> S[El tope de créditos]
    S --> K{Tipo}
    K -->|tarea| T[El chat]
    K -->|tablero| D[Los datos y el archivo]
    T --> N[Un aviso, con el enlace]
    D --> N
```

1. **Cada minuto** el trabajo `tenshi:schedules` toma los que llegaron a su hora. A cada uno lo pasa a su próxima hora con un `UPDATE` que nombra la anterior, y su vez entra a la cola **en la misma transacción**. Dos máquinas nunca corren la misma vez.
2. **La cola** lo corre. Si el modelo no contesta, lo intenta otra vez un poco después (tres veces), y sigue siendo una sola vez.
3. **La persona se lee de nuevo**: su rol, su empresa, sus permisos. No se guarda nada del día en que lo programó.
4. **El tope de créditos** vigila todo lo que pasa adentro: el modelo, la revisión de las reglas, una búsqueda en la web ([Créditos de IA](credits.md)).
5. **Un solo aviso** dice cómo terminó, con su enlace ([Notificaciones](notifications-and-email.md)).

### ¿Corre aunque nadie tenga la sesión abierta?

**Sí.** Lo programado es una fila de la base de datos (`schedules`), no algo del navegador, y quien lo corre es el worker de tu servidor. La persona puede cerrar la página, apagar la computadora o tener la sesión vencida: da lo mismo. Lo que tiene que estar encendido es el **servidor**, con los trabajos (`JOBS.ENABLED`) y el módulo `queue`.

El admin de una empresa, que dirige su equipo, programa «resume lo que está pendiente» de lunes a viernes a las 8:00:

| Qué pasa | A las 8:00 |
|---|---|
| El domingo por la noche cierra su portátil | El lunes corre. A las 8:01 tiene el aviso, y el correo si lo pidió |
| El martes cambia su rol, y ve menos cosas | El miércoles corre con el rol de **ese momento**: el resumen solo trae lo que puede ver ahora. No se guarda nada del día en que lo programó |
| El jueves alguien borra esa tarea de la empresa | No corre: `failed`, `not_available` |
| El viernes deja la empresa | No corre: `failed`, `no_access`. Lo programado se apaga solo, y no se le manda nada |
| El servidor estuvo detenido de 7:50 a 8:20 | Corre a las 8:20, una vez. Después de `SCHEDULES.LATE_HOURS` (12) horas se salta: `late` |

> **¿Es estándar?** Sí. Las tareas programadas de ChatGPT y los flujos programados de Zapier o Power Automate corren en sus servidores, con la cuenta de la persona, mientras nadie tiene la página abierta.

### Cómo termina cada vez

`last` de lo programado, y cada fila de `GET /schedules/:id/runs`, trae un `status` y, si no terminó bien, un `reason`:

| `status` | Qué significa |
|---|---|
| `queued`, `running` | Va en camino |
| `done` | Terminó; `link` abre el resultado |
| `waiting` | Preparó un cambio, y espera la aprobación en `link` |
| `failed` | No pudo; `reason` dice por qué |
| `skipped` | No se intentó: `late` (el servidor estuvo detenido mucho tiempo) u `open` (la anterior sigue esperando) |

| `reason` | Qué pasó | Qué hace la persona |
|---|---|---|
| `cap` | Necesitaba más créditos que los que permite cada vez | Subir `max_credits`, o usar un nivel más barato |
| `no_credits` | Se acabaron los créditos | Comprar más, o esperar al próximo mes |
| `rules` | Las reglas de la IA de la empresa detuvieron la pregunta | Cambiar la tarea |
| `no_sources` | Los archivos no dicen nada sobre eso | Agregar el archivo |
| `not_available` | La tarea o el tablero ya no está, o ahora no puede usarlo | Elegir otro |
| `values` | La tarea ahora pide otros espacios | Abrirla y llenarlos |
| `no_access` | Ya no puede programar aquí | Pedírselo a su administrador |
| `failed` | Otra cosa; está en el registro del servidor | Nada: lo intenta otra vez a su próxima hora |

**Tres fallas seguidas lo apagan** (`SCHEDULES.MAX_FAILURES`), con un último aviso. `off_reason` es `failures`, y encenderlo empieza la cuenta de nuevo. Una vez hecha a mano no cuenta.

### Las rutas

Todas las rutas piden `schedule.use` (lo tienen los roles de administrador y de cliente) y solo llegan a lo propio.

| Ruta | Qué hace |
|---|---|
| `GET /schedules` | Los míos, lo que se puede programar ahora (`kinds`) y los límites |
| `GET /schedules/:id` | Uno |
| `POST /schedules`, `PUT /schedules/:id` | Escribirlo. Pasado `SCHEDULES.MAX_PERSON`: `409`, `too_many_schedules` |
| `PUT /schedules/:id/active` | Encender o apagar |
| `DELETE /schedules/:id` | Con su historial. Las conversaciones que hizo se quedan |
| `POST /schedules/:id/run` | Una vez ahora, también si está apagado. `409` (`schedule_open`) mientras la anterior no termine |
| `GET /schedules/:id/runs` | Las últimas 30 veces |

### Programa algo tuyo

Lo que se puede programar es una lista, y los módulos la llenan. En el `onLoad` del tuyo:

```ts
registerScheduleKind({
    kind: "stock-count",
    spends: false,
    files: [],
    isOn: () => true,
    // Antes de guardarlo: lanza un RequestError (400, 404...) cuando esta persona no puede, y contesta su título
    async check(person, targetId, options) {
        const store = await findStoreFor(person, targetId);
        return { title: `Stock of ${store.name}`, options: {} };
    },
    // A su hora, como la persona. La cola intenta otra vez un error
    async run(person, { targetId }) {
        const count = await countStock(person, targetId);
        return { status: "done", link: `/stock/${count.id}` };
    },
});
```

Las horas, la cola, los reintentos, los avisos, el historial y el tope ya están hechos.

### ¿Cuál elijo?

| Quieres | Pon | Ejemplo |
|---|---|---|
| Tareas y tableros que corran solos | `MODULES.schedules: true` | Un SaaS con IA y reportes |
| Solo tableros, sin IA | `MODULES.schedules: true`, `MODULES.ai: false` | Un producto que todavía no vende IA |
| Que los datos nunca salgan en un correo | `SCHEDULES.EMAIL_FILES: false` | Clínicas, bancos: el correo solo trae el enlace |
| Un tope más bajo para todos | `AI.AGENTS.MAX_CREDITS` y `AI.AGENTS.DEFAULT_MAX_CREDITS` | Nadie puede darle más de 200 créditos a lo programado |
| Solo para algunos roles | Quítales a los demás el permiso `schedule.use` | Solo los gerentes |
| Que nada corra solo | `MODULES.schedules: false` | Las rutas responden `404` y el menú las esconde |

Necesita el módulo `queue`, y los trabajos encendidos (`JOBS.ENABLED`). Todas las claves: [Configuración, SCHEDULES](../CONFIGURATION.md#schedules).

## 4. Por qué se hizo así

- **¿Por qué corre como la persona, y no como el sistema?** Un proceso del sistema puede leerlo todo. El día que su tarea quede mal escrita, o que la engañe un texto que lee, lo muestra todo. Como la persona, lo peor que puede hacer es lo que ella misma podría.
- **¿Por qué los permisos se leen de nuevo cada vez?** La gente cambia de rol y se va. Si guardara los permisos de enero, seguiría trabajando para alguien que se fue en marzo.
- **¿Por qué no hay un «aprobar siempre»?** Es el botón que todos tocan el segundo día, y después nadie revisa. Lo que lee corre solo; lo que cambia algo tiene una persona detrás.
- **¿Por qué se salta una hora que pasó hace mucho?** El resumen del lunes en la mañana, el martes en la noche, es ruido. Y un servidor que vuelve después de un día gastaría los créditos de todos de una vez.
- **¿Por qué se apaga solo?** Algo que falla todos los días manda un correo todos los días, y la gente aprende a ignorar los correos de la aplicación.

## 5. Qué protege

- **Los créditos.** La llamada que pasaría el tope se rechaza **antes** de enviarse. El tope del mes, el del rol y el del plan se revisan como siempre.
- **La empresa.** Corre dentro de la empresa donde se programó. Quien sale de ella, o queda suspendido, no tiene más veces: se apaga solo y no se le manda nada.
- **El correo.** Nunca trae lo que escribió la IA, solo el título y el enlace. Un correo se lee en pantallas compartidas y se reenvía.
- **El enlace.** Pasa por una página que abre la empresa correcta, y solo después de iniciar sesión.
- **El exceso.** Un límite por persona, una sola vez a la vez por cada programado, y un límite para «correr ahora».
- **Auditoría y privacidad.** Crear, cambiar y borrar uno queda en la auditoría: qué y cuándo, nunca los valores que escribió la persona. La exportación de privacidad los trae, y borrar la cuenta los borra.

## 6. Estudia las pruebas

| Prueba | Qué muestra |
|---|---|
| `test/unit/Schedules.test.ts` | La próxima hora con un cambio de reloj y con meses cortos, lo que puede decir un cuerpo, el tope de créditos, los textos en cinco idiomas |
| `test/e2e/Schedules.e2e.test.ts` | Una tarea a su hora; un cambio que espera su aprobación; el tope; las fallas seguidas; un proveedor caído; el archivo de un tablero; quien salió de la empresa; nadie ve lo de otra persona |

## 7. Para entrevistas

**«¿Cómo corres algo todos los días para miles de personas?»** No con un reloj para cada una. Cada fila guarda su próxima hora, con un índice. Un trabajo por minuto toma las que ya tocan y las pone en una cola, y los «workers» las corren. Más personas son más filas, y más máquinas son más velocidad.

**«¿Cómo evitas que corra dos veces?»** La fila se toma con `UPDATE ... WHERE next_run_at = <la que leí>`. Solo una máquina cambia la fila, y solo esa agrega el trabajo, en la misma transacción.

**«¿Cómo dejas que una IA trabaje sola sin miedo?»** Con los permisos de la persona, un límite de dinero, una persona que aprueba cada cambio y un historial de lo que hizo.

## 8. Pruébalo tú

1. Programa una tarea para dentro de dos minutos y espera su aviso. Abre la conversación.
2. Ponle `max_credits: 1` y córrela ahora con `POST /schedules/:id/run`. Lee su `reason`.
3. Programa una tarea que invite a una persona. Mira que la invitación no existe hasta que la apruebas.
4. Detén el servidor antes de la hora de un programado y enciéndelo 10 minutos después. Luego hazlo otra vez con `SCHEDULES.LATE_HOURS` en `0.1`.

---

**Anterior:** [Reportes y tableros](reports.md) · **Siguiente:** [El chat para los clientes de tu cliente](customer-chat.md) · **Índice:** [Índice de la documentación](../README.md)
