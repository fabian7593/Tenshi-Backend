# Reportes

> **Módulos cubiertos:** `reports`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 16 min
> English: [original](../../en/modules/reports.md)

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

«¿Cuántas personas entraron este mes?» «¿Quién gasta los créditos de la IA?» Todo SaaS recibe estas preguntas, y casi todos las contestan con una pantalla nueva cada vez. El módulo `reports` (3.1.25) las contesta con un solo motor y tres puertas:

- **A mano.** La persona elige qué contar, por qué cosa y desde cuándo. No hace falta la IA.
- **En palabras.** Escribe la pregunta y la IA la convierte en esas mismas elecciones (`POST /reports/draft`).
- **En el chat.** El modelo usa la herramienta `report_query`, y la respuesta trae su gráfico ([IA y agentes](ai-and-agents.md)).

Un reporte también puede llegar solo a una hora, con su archivo ([Programados](schedules.md)).

Un gráfico se guarda en un **reporte**: de la persona, de la empresa (para todos o para algunos roles), compartido por una agencia con sus espacios de cliente, o escrito en el código de tu aplicación. Un reporte guarda **lo que pregunta cada gráfico, nunca una respuesta**: siempre son los datos de hoy, con los permisos de quien mira.

**Aquí nadie escribe SQL, y la IA menos que nadie.** Una persona o un modelo solo elige nombres de una lista cerrada, el **catálogo**. El SQL lo escribe Tenshi.

### Qué abre Tenshi

| Conjunto de datos | Qué es | Quién lo lee |
|---|---|---|
| `members` | El equipo: persona, rol, estado, desde cuándo | `organization.member_read` |
| `invitations` | Las invitaciones y si se aceptaron | `organization.invite` |
| `ai_usage` | Cada vez que trabajó la IA: quién, para qué, sus créditos | `ai.usage_organization`; los demás, sus propias filas |
| `payments` | Los pagos: monto, estado, para qué fueron | `organization.billing` (modo single: `payment.get_all`); los demás, los suyos |
| `companies`, `accounts`, `subscriptions`, `payments_all`, `ai_usage_all`, `activity` | Toda la plataforma, con el costo de la IA | Solo el super admin, fuera de una empresa |

`GET /reports/catalog` responde lo que puede preguntar **esta** persona, en su idioma. Los datos de un módulo apagado no están.

## 2. Un ejemplo pequeño y completo

«Los créditos de la IA por persona, este mes»:

```bash
curl -X POST http://localhost:3000/reports/query \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "dataset": "ai_usage", "measures": ["sum:credits"], "groups": ["person"], "period": "this_month" }'
```

```json
{
  "data": {
    "dataset": { "name": "ai_usage", "label": "Uso de la IA" },
    "reach": "all",
    "chart": "bar",
    "columns": [
      { "key": "person", "role": "group", "type": "text", "label": "Persona" },
      { "key": "sum:credits", "role": "measure", "type": "number", "label": "Créditos", "operation": "sum" }
    ],
    "rows": [["Member A", 420], ["Member B", 96]],
    "range": { "from": "2026-12-01", "to": "2026-12-15" },
    "truncated": false
  }
}
```

Las partes de una consulta, todas con nombres del catálogo:

| Parte | Qué dice | Ejemplo |
|---|---|---|
| `measures` | Qué se cuenta: `count`, o `sum`, `avg`, `min`, `max`, `distinct` de un campo | `["sum:credits"]` |
| `groups` | Un resultado por cada...; una fecha con su paso (`day`, `week`, `month`, `year`). Dos como máximo | `["created:month", "status"]` |
| `columns` | Las filas una por una, en vez de contar | `["person", "joined"]` |
| `only` | La forma corta de filtrar por valores de una lista cerrada; varios del mismo campo: cualquiera de ellos | `["status:pending"]` |
| `filters` | Solo las filas que cumplen todos | `[{ "field": "status", "op": "is", "value": "active" }]` |
| `period` | `today`, `yesterday`, `this_week`, `last_week`, `last_7_days`, `last_30_days`, `this_month`, `last_month`, `last_12_months`, `this_year`, `last_year`, `all`, `last_<número>_<days, weeks, months o years>`, o `custom` con `from` y `to` | `"last_45_days"` |
| `order`, `limit` | Los primeros | `{ "by": "sum:credits", "dir": "desc" }`, `5` |
| `chart` | `auto` (por la forma de la respuesta), `number`, `line`, `bar` o `table` | `"auto"` |

Detalles que se pasan por alto:

- **`reach: "own"`**: la persona lee solo sus propias filas. La pantalla debe decirlo, o creerá que es toda la empresa.
- **`previous`**: un número solo trae también el mismo del periodo anterior, para comparar. Un mes se compara con **los mismos días** del mes anterior.
- **«Los últimos N» cuentan también el de hoy.** En diciembre, `last_3_months` es octubre, noviembre y lo que va de diciembre: tres puntos por mes. El máximo son 999 días, 260 semanas, 120 meses o 20 años. `last_7_days` es solo el más común.
- **Dos monedas nunca se suman.** Un monto siempre viene con su moneda (una fila por cada una), en unidades menores (centavos).
- **Un día sin filas es 0**, no un hueco en la línea.

## 3. Cómo funciona por dentro

```mermaid
flowchart LR
    H[A mano] --> Q[readReportQuery<br/>solo nombres del catálogo]
    W[En palabras] --> AI[La IA escribe la consulta] --> Q
    C[Chat: report_query] --> Q
    D[Reporte] --> Q
    Q --> R[ReportRunner<br/>escribe el SQL]
    R --> DB[(Base de datos<br/>un SELECT con límite de tiempo)]
    DB --> V[Tabla o gráfico]
    V --> F[CSV, Excel, PDF, PowerPoint]
```

- **El catálogo** (`tenshi/reports/Datasets.ts`) se arma para cada persona: sus permisos, su empresa, su idioma.
- **La consulta** (`ReportQuery.ts`) se lee con ese catálogo. Un nombre que no está se rechaza con los nombres que hay, así un modelo se corrige solo.
- **El SQL** (`ReportRunner.ts`) toma cada tabla y cada columna de la declaración, y cada valor va como parámetro. La condición de la empresa la escribe el motor, no la consulta.
- **Las fechas** usan el reloj de `REPORTS.TIMEZONE`, con sus cambios de hora.
- **En palabras** (`POST /reports/draft`): el modelo recibe los nombres del catálogo y la pregunta, nunca una fila. Tenshi también le dice qué valores y campos nombra la pregunta («fallaron» es `status:failed`), que es donde se equivoca un modelo pequeño. El número de «los últimos 45 días» también lo lee el código, en cualquiera de los cinco idiomas, y el modelo solo recibe su nombre (`last_45_days`). Su respuesta es JSON revisado contra un esquema, se corrigen sus pequeños descuidos (`ReportDraft.ts`), y luego se lee como cualquier otra consulta. Si está mal, recibe el motivo e intenta de nuevo, tres veces como máximo. Si los datos no lo tienen, la respuesta es `result: null`, `reason: "not_in_data"`: lo dice en vez de inventar.
- **En el chat**, el mensaje guarda una **tarjeta** con la consulta. Al abrirla otro día, la pantalla pregunta de nuevo.
- **Archivos** (`POST /reports/export`): `csv`, `xlsx` (una hoja por gráfico, con números y fechas de verdad), `pdf` y `pptx` (el dibujo y sus números). Llevan la marca de la empresa: su logo (PNG o JPEG; sin logo, su letra en su color), su color y su nombre, con la fecha en el reloj de `REPORTS.TIMEZONE` y el número de cada página. El nombre de la aplicación va pequeño al pie, y no aparece en una empresa que lo oculta (`hide_powered_by`). Los escribe Tenshi, sin otra dependencia: los gráficos de una presentación son formas que una persona puede mover y colorear, no gráficos de Excel.
- **No gastan créditos.** Un reporte, una consulta y un archivo le preguntan a la base de datos, nunca a un modelo. Solo gasta preguntar en palabras (`POST /reports/draft`, y el chat).

### Rutas

| Ruta | Permiso | Qué hace |
|---|---|---|
| `GET /reports/catalog` | `report.use` | Lo que puedo preguntar |
| `POST /reports/query` | `report.use` | Responde una consulta |
| `POST /reports/results` | `report.use` | Los gráficos de un reporte a la vez. Uno que falla dice por qué (`no_access`, `invalid`, `too_slow`, `failed`) y los demás siguen |
| `POST /reports/draft` | `report.use`, pieza `reports` de la IA | Una pregunta en palabras |
| `POST /reports/export` | `report.use` | Un archivo |
| `GET /reports/dashboards`, `GET /reports/dashboards/:id` | `report.use` | Los que veo |
| `POST`, `PUT`, `DELETE /reports/dashboards` | `report.use`; uno de la empresa, también `report.manage` | Escribirlos |

Los roles admin y cliente reciben `report.use`; el admin y el dueño de una empresa, `report.manage`. **El permiso del módulo solo abre la puerta**: lo que se puede leer lo decide el permiso de cada conjunto de datos.

### Abre tus propios datos

Nada de tu aplicación está abierto hasta que tú lo digas. En su módulo:

```ts
export const shopModule = defineModule({
    name: "shop",
    // ...
    datasets: [{
        name: "orders", entity: Order, scope: "company", permission: "order.get_all",
        own: { column: "seller_id" },
        label: "Orders", description: "One row per order of the shop", date: "created",
        where: [{ column: "is_deleted", is: 0 }],
        relations: [{ name: "seller", entity: User, on: "seller_id" }],
        fields: [
            { name: "created", label: "Date", type: "date", column: "created_date" },
            { name: "state", label: "State", type: "choice", column: "status", choices: [{ value: "paid", label: "Paid" }] },
            { name: "total", label: "Total", type: "money", column: "total", currency: "currency" },
            { name: "seller", label: "Seller", type: "text", of: "seller", columns: ["first_name", "last_name"], identity: true },
            { name: "email", label: "Email", type: "text", column: "customer_email", sensitive: true },
        ],
    }],
});
```

Con eso, los pedidos están en el catálogo, en la caja «en palabras» y en el chat. Las palabras importantes:

- `scope`: `company` (las filas de la empresa de la petición), `person` (las filas de quien pregunta) o `platform` (todas, solo para el super admin).
- `permission` es el que ya revisan las rutas de tu módulo. `own` deja que quien no lo tiene lea **sus propias** filas.
- `sensitive`: una persona lo puede agregar a mano a una lista; **a ningún modelo se le dice que existe**.
- `identity`: dos personas con el mismo nombre se cuentan aparte.
- `choices`: una columna que guarda un código que la gente conoce por un nombre es `choice`, nunca `text`: los reportes escriben el nombre y una condición se elige de una lista. Puede ser una función de la persona. `tenshi/reports/ReportChoices.ts` trae los planes, los países y los idiomas: `choices: planChoices`.
- `label` y `description` los leen la persona y el modelo. Sus textos en cada idioma van en `reports.<idioma>.json` (`datasets.<nombre>.label`, `.fields.<campo>`...).

La declaración se revisa cuando arranca la aplicación: un campo sin su columna, un monto sin su moneda o unos datos sin permiso detienen el arranque, con el motivo.

**Un reporte que viene con tu aplicación**, para quien pueda leer sus datos:

```ts
registerDashboard({
    name: "sales", title: "Sales", description: "What was sold, and who sold it.",
    widgets: [
        { key: "sold", title: "Sold", query: { dataset: "orders", measures: ["sum:total"], period: "this_month" } },
        { key: "sellers", title: "By seller", size: "wide", query: { dataset: "orders", measures: ["sum:total"], groups: ["seller"] } },
    ],
});
```

### ¿Cuál elijo?

| Quieres | Pon | Ejemplo |
|---|---|---|
| Reportes a mano, sin IA | `MODULES.reports: true`, `AI.FEATURES.REPORTS: false` | Un producto que todavía no vende IA |
| Preguntas en palabras para todos | `AI.FEATURES.REPORTS: true` | Todos los planes tienen IA |
| Preguntas en palabras solo en los planes pagados | `AI.PLAN_FEATURES: ["reports"]` y `ai_reports` en esos planes | El plan gratis arma sus gráficos a mano |
| Sin los reportes de Tenshi | `REPORTS.TEMPLATES: []` | Tú traes los tuyos con `registerDashboard` |
| Los días en la hora de tus clientes | `REPORTS.TIMEZONE: "America/Costa_Rica"` | Tu servidor corre en UTC y tus clientes están en un solo país |
| Nada de reportes | `MODULES.reports: false` | Las rutas responden `404` y el menú los esconde |

Todas las claves: [Configuración, REPORTS](../CONFIGURATION.md#reports).

## 4. Por qué se hizo así

- **¿Por qué no dejar que la IA escriba SQL?** Es la demo más rápida y la peor idea en producción: una orden escondida en los datos puede pedir otras tablas, un `JOIN` mal hecho da un número equivocado que parece correcto, y una condición olvidada muestra los datos de otra empresa. Las herramientas de inteligencia de negocios lo resolvieron antes de la IA: una **capa semántica**, donde alguien que conoce los datos les pone nombre a las cosas que se pueden preguntar.
- **¿Por qué solo relaciones a una fila?** Una relación a muchas filas cuenta cada una varias veces. Los totales saldrían mal en silencio, así que no se puede declarar.
- **¿Por qué un reporte sin sus respuestas?** Una respuesta guardada envejece, y le mostraría a una persona lo que quizá ya no puede leer.
- **¿Por qué no una librería de gráficos para los archivos?** Los archivos necesitan cuatro formas. El código es poco, no tiene partes nativas y funciona igual en cualquier servidor.

## 5. Qué protege

- **La empresa.** Está en el `WHERE` de cada consulta, escrita por el motor. Una consulta no tiene forma de nombrarla.
- **Los permisos de ahora.** Un reporte, una tarjeta del chat o un archivo pregunta de nuevo con los permisos de quien mira, en ese momento.
- **Los campos sensibles.** Un modelo nunca recibe sus nombres ni sus valores, y al que los pide se le dice que no existen.
- **La base de datos.** Cada consulta es un solo `SELECT` con un límite de tiempo (`REPORTS.TIMEOUT_MS`), un límite de filas y un límite de peticiones por persona. Una lenta responde `503` (`report_too_slow`) y no bloquea a las demás.
- **Las hojas de cálculo.** Un texto que empieza con `=`, `+`, `-` o `@` nunca corre como fórmula en Excel: un cliente que se pone de nombre `=HYPERLINK(...)` sigue siendo un texto.
- **Auditoría y privacidad.** Escribir un reporte de la empresa queda en la auditoría. La exportación de privacidad trae los reportes de una persona, y al borrar la cuenta se borran.

## 6. Estudia las pruebas

| Prueba | Qué muestra |
|---|---|
| `test/unit/Reports.test.ts` | Los días con un cambio de hora, las consultas hostiles que se rechazan, cómo se dibuja cada respuesta, y los archivos |
| `test/e2e/Reports.e2e.test.ts` | Tres empresas con sus datos: nadie lee los de otra; filas propias; monedas; campos sensibles; reportes por rol y por agencia; la pregunta en palabras; la tarjeta del chat; los archivos; la privacidad |

## 7. Para entrevistas

**«¿Cómo dejas que una IA conteste preguntas sobre tu base de datos?»** No con SQL. Le doy un catálogo de nombres, contesta JSON revisado contra un esquema, y mi código escribe el SQL con parámetros y con la condición de la empresa. Lo peor que puede hacer es preguntar lo que no era.

**«¿Qué es una capa semántica?»** El lugar donde cada número tiene una sola definición («persona activa», «monto pagado») y su permiso. Cada pantalla, archivo y modelo usa la misma, así dos reportes nunca dan dos totales.

**«¿Cómo evitas que un reporte ponga lentos a todos?»** Un límite de tiempo en la base de datos, un límite de filas, pocos gráficos a la vez por persona y un límite de peticiones.

## 8. Pruébalo tú

1. `GET /reports/catalog` como dueño de una empresa, y como miembro sin permisos. Compara `reach`.
2. Pide los miembros agrupados por `organization_id`. Lee el `400`: dice qué campos hay.
3. Declara los datos de una de tus tablas con un campo `sensitive`, corre `npm run contract` y pregunta por ellos en el chat. Luego pídele al chat el campo sensible.
4. Guarda un reporte de la empresa con un gráfico de los miembros, y ábrelo como un miembro sin ese permiso: ese gráfico dice `no_access` y los demás siguen ahí.

---

**Anterior:** [Prompts y evals](prompts-and-evals.md) · **Siguiente:** [Programados](schedules.md) · **Índice:** [Índice de la documentación](../README.md)
