# Módulos y el generador

> **Módulos cubiertos:** `core`
> **Nivel:** básico  ·  **Tiempo de lectura:** 15 min
> English: [original](../../en/core/modules-and-generator.md)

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

Un **módulo** es una función completa con todo lo que trae, declarada en un solo archivo con `defineModule`: rutas, entidades, migraciones, jobs, permisos, acciones auditadas y manejadores de privacidad. Encender o apagar una función es una línea en `MODULES`.

No escribes un módulo a mano. El **generador** (`npm run tenshi generate ...`) escribe los archivos, las pruebas y el registro; después tú completas las reglas del negocio.

## 2. Un ejemplo pequeño y completo

Primero pregúntale al generador qué *escribiría*, sin escribir nada (`--dry-run`). Esta es la salida real para un módulo llamado `DocsDemo` con tres campos:

```bash
npm run tenshi -- generate module DocsDemo --fields="title:string!,qty:int,note:text?" --dry-run
```

```text
would create src/entity/DocsDemo.ts
would create src/migrations/docsdemo/1795997124077-DocsDemo.ts
would create src/modules/docsdemo/dtos/DocsDemoDTO.ts
would create src/modules/docsdemo/validations/DocsDemoValidations.ts
would create src/modules/docsdemo/repositories/DocsDemoRepository.ts
would create src/modules/docsdemo/services/DocsDemoService.ts
would create src/modules/docsdemo/controllers/DocsDemoController.ts
would create src/modules/docsdemo/routers/DocsDemoRoutes.ts
would create src/modules/docsdemo/DocsDemoModule.ts
would create test/unit/DocsDemo.test.ts
would create test/integration/DocsDemo.test.ts
would create test/e2e/DocsDemo.e2e.test.ts
would add DocsDemo to APP_MODULES in src/appModules.ts
would create src/modules/docsdemo/module.spec.json

Dry run: nothing was written.
```

Cómo leerla:

| Línea | Qué es |
|---|---|
| `src/entity/...` | La entidad de TypeORM (`title` es obligatorio y único: `string!`; `note` es texto opcional: `text?`). |
| `src/migrations/docsdemo/...` | Una migración **idempotente** (`CREATE TABLE IF NOT EXISTS`) en la carpeta propia del módulo. |
| `dtos`, `validations`, `repositories`, `services`, `controllers`, `routers` | Las capas de [la guía anterior](request-lifecycle.md), un archivo por cada una. |
| `DocsDemoModule.ts` | La llamada a `defineModule`: la única fuente de verdad del módulo. |
| 3 archivos de pruebas | Pruebas unitarias, de integración (con base de datos) y e2e. |
| `add ... to APP_MODULES` | El registro, hecho en los anclajes `// tenshi:generated-imports` y `// tenshi:generated-modules`. |
| `module.spec.json` | La especificación del módulo, para que `generate entity` y `generate endpoint` puedan editarlo después. |

Un módulo con varias tablas sale de un archivo de especificación. Este es un dry run real con el ejemplo que viene en el repositorio:

```bash
npm run tenshi -- generate --spec automation/specs/examples/task-list.json --dry-run
```

Planea dos tablas (`TaskList`, `Task`), una migración para todo el módulo (`src/migrations/tasks/...-Tasks.ts`), un juego de capas por tabla, **un solo** `TasksModule.ts`, seis archivos de pruebas y la línea en `APP_MODULES`.

El `defineModule` generado se ve así (viene de la plantilla en `automation/ModuleGenerator.ts`; la lista de permisos depende de las opciones):

```ts
export const docsDemoModule = defineModule({
    name: "docsdemo",
    version: "1.0.0",
    description: "...",
    enabledByDefault: true,
    routes: () => [new DocsDemoRoutes()],
    entities: [DocsDemo],
    migrations: [appModuleMigrationsDir("docsdemo")],
    permissions: [ /* módulo + acciones, con grantTo y texts */ ],
    // Siempre se escriben en el registro de auditoría, aunque AUDIT.ENABLED esté apagado
    auditedActions: ["docsdemo.created", "docsdemo.updated", "docsdemo.deleted"],
});
```

El límite del plan sobre las filas de una tabla lo escribe el generador ([cuántas permite un plan](#cuántas-permite-un-plan)). Si el módulo abre algo que solo tienen algunos planes, limita otra cosa o gasta sus propios créditos, lo dice con `planFeatures`, `planLimits` y `creditTypes`: el editor de planes los lista por su nombre ([Facturación, 3.16](../modules/billing.md#316-lo-que-puede-incluir-un-plan-por-su-nombre)).

Enciende y apaga módulos desde la CLI. Son mensajes reales, de `automation/ModuleCatalog.ts`:

```bash
npm run tenshi -- module enable credits
# credits ... is turned on too: <module> needs it   (una línea por cada dependencia que agrega)
# Turned on: credits
# It is still off in tenshi-config.prod.json: ...   (solo si otro ambiente lo tiene apagado)
# Restart the app, and run npm run setup (or npm run migration:run) so its tables are created. ...

npm run tenshi -- module disable credits
# Turned off: credits
# Its routes answer 404 and its jobs stop; its data stays. npm run module:purge -- credits deletes it (with a backup).
```

`module status` imprime una línea por módulo: su nombre, `on`/`off`, `core`, y `installed <version>` o `not installed` (más `, has data`).

## 3. Cómo funciona por dentro

**Dónde vive cada pieza.**

- `tenshi/modules/defineModule.ts`: el tipo de un módulo y sus validaciones. Una definición incorrecta detiene el arranque con un mensaje que nombra el módulo. `openRoutes` lista las rutas del módulo que puede llamar cualquiera, o cualquiera con sesión, cada una con su motivo: la prueba que revisa quién puede llamar qué lo lee ahí ([Pruebas](../TESTING.md#quién-puede-llamar-qué-y-quién-llega-a-qué)). `seed` escribe las filas del módulo cuando se conecta la base de datos; `seedDeclared`, cuando todos los módulos ya corrieron su `onLoad`, las filas de lo que los otros módulos declararon ahí. Las dos solo agregan lo que falta.
- `tenshi/modules/ModuleRegistry.ts`: el registro (`moduleRegistry`). Conoce todos los módulos y aplica las reglas de abajo.
- `src/appModules.ts`: la **composición** de tu aplicación: los módulos incluidos más los tuyos, en el orden en que se montan sus rutas. Al importarlo se registran. El framework lo encuentra por convención (`tenshi/app/Composition.ts`), nunca con un import estático desde `src/`.
- `tenshi/modules/ModuleStateRepository.ts` y la tabla `tenshi_modules`: el estado *real* (instalado, versión, tiene datos).
- `tenshi/modules/ModuleRoutes.ts`: monta los routers de cada módulo detrás de una **compuerta** que responde 404 mientras el módulo está apagado.

**Encendido, instalado, cargado, activo.**

| Palabra | Significado | De dónde sale |
|---|---|---|
| **On** (encendido) | Tú lo quieres. Los módulos core siempre están encendidos; los demás siguen `MODULES.<name>` y luego `enabledByDefault`. | `tenshi-config.json` → `MODULES` |
| **Installed** (instalado) | Sus tablas existen. Un módulo con migraciones está instalado cuando una de sus migraciones está registrada en la tabla de migraciones. | base de datos (`tenshi_modules` + migraciones) |
| **Loaded** (cargado) | Este proceso registró sus entidades y migraciones al arrancar. | arranque del proceso |
| **Active** (activo) | Cargado **y** encendido: las rutas responden, los jobs corren, los suscriptores escuchan. | ambos |

**Encender no es instalar.** Encender un módulo en el archivo no crea tablas. El arranque carga las entidades y las carpetas de migraciones solo de los módulos que están encendidos o instalados, así que las tablas de un módulo que nunca se encendió no se crean jamás. La primera vez que enciendes uno: edita `MODULES` (o usa `module enable`), ejecuta `npm run setup` (o `npm run migration:run`) y reinicia. Una recarga en caliente del archivo dice "needs a restart" si este proceso no cargó el módulo.

**Apagar es suave.** Las rutas responden 404, los jobs se saltan su ejecución, la cola deja de tomar sus tipos de trabajo y los suscriptores dejan de oír eventos. **Los datos nunca se tocan**, y la exportación y el borrado de privacidad igual los alcanzan. Volver a encenderlo no necesita reinicio si se quedó cargado.

**Reglas que aplica el registro** (`ModuleRegistry.ts`):

- la aplicación no arranca cuando un módulo encendido necesita otro que está apagado o es desconocido (`dependsOn`);
- una recarga en caliente que apagaría un módulo que otro módulo encendido necesita **no se aplica**;
- `npm run tenshi module purge <name> --confirm="delete <name>"` borra las tablas. Se niega si el módulo es core, sigue encendido, lo necesita otro módulo, una llave foránea de fuera lo referencia, o falta el texto de confirmación. Primero escribe un respaldo `.sql`, luego elimina las tablas, olvida las migraciones y lo marca como no instalado.

```mermaid
flowchart LR
    A["tenshi-config.json<br/>MODULES"] --> R[ModuleRegistry]
    B["src/appModules.ts<br/>APP_MODULES"] --> R
    S[("tenshi_modules<br/>+ tabla de migraciones")] --> R
    R --> L["Carga entidades y<br/>migraciones de módulos encendidos o instalados"]
    R --> G["Compuerta: las rutas responden 404<br/>mientras está apagado"]
    R --> J["Jobs, manejadores de cola,<br/>suscriptores solo mientras está activo"]
```

**Los comandos del generador** (`automation/Tenshi.ts`, `GenerateCommand.ts`, `ModuleGenerator.ts`):

| Comando | Qué hace |
|---|---|
| `generate module <Name> [--personal] [--tenant] [--member-access=<a>] [--plan-limit=<l>] [--folder=<f>] [--fields=a:string!,b:int,c:text?]` | Una tabla: todos los archivos de arriba. `--personal` y `--tenant` dicen [de quién son las filas](#de-quién-son-las-filas), `--member-access` [qué hace el equipo](#lo-que-puede-hacer-tu-equipo-con-una-tabla) y `--plan-limit` [cuántas permite un plan](#cuántas-permite-un-plan). |
| `generate -- --spec <file.json>` | Varias tablas, relaciones 1-N y N-N, índices, endpoints extra, permisos. Esquema: `automation/specs/tenshi-spec.schema.json`. |
| `generate entity <module> <Name> [--personal] [--tenant] [--member-access=<a>] [--plan-limit=<l>] [--belongs-to=<Table>] [--many-to-many=<Table>]` | Agrega una tabla (con su propia migración) a un módulo que ya existe. |
| `generate endpoint <module> <Table> <name> [--method=POST]` | Agrega una ruta con un método de servicio que lanza "not written yet" (un `TODO` que tú completas). |
| `--dry-run`, `--no-tests`, `--no-contract` | Solo muestra / no ejecuta las pruebas escritas / no ejecuta `npm run contract`. |

El generador **nunca sobrescribe** un archivo (avisa `kept`). Al terminar ejecuta `npm run contract` y las pruebas que escribió. `generate entity` y `generate endpoint` necesitan el `module.spec.json` de un módulo creado por el generador; en un módulo hecho a mano lo dicen y no escriben nada (mensaje real: *There is no src/modules/<m>/module.spec.json ... Add the table or the route by hand*).

#### Los tipos de un campo

| Tipo | Qué guarda | Columna |
|---|---|---|
| `string` | Un texto corto, hasta 255 letras: un nombre, un teléfono, un correo | `varchar(255)` |
| `text` | Un texto largo: una nota, una descripción | `text` |
| `int` | Un número entero: una cantidad, minutos, **dinero en centavos** | `int` |
| `number` | Un número con decimales: un peso, una distancia | `double` |
| `boolean` | Sí o no | `tinyint` |
| `date`, `datetime` | Un día; un día y una hora ([la diferencia](#fechas-y-campos-con-valores-fijos)) | `date`, `datetime` |
| `options` | Un valor de un grupo fijo, decidido por el programa | `varchar(60)` |
| `list` | Un valor de una lista que edita quien maneja el SaaS | `varchar(100)` |
| `json` | Una estructura pequeña sin columnas propias | `json` |

`?` hace el campo opcional y `!` lo hace [único](#valores-que-no-se-repiten).

**Para dinero, ¿cuál elijo?** `int`, en la unidad más pequeña: 19.00 es `1900`. Un `double` redondea, y después de muchas sumas falta un centavo. Tenshi guarda así sus propios precios. `number` sirve para un monto que solo se muestra y nunca se suma.

#### De quién son las filas

| Escribes | Quién ve una fila | Ejemplo |
|---|---|---|
| Nada | Solo el administrador. Un cliente recibe `403` | El catálogo del SaaS, una lista de precios |
| `--personal` | La persona que la creó, y el administrador | Un hábito, una nota, un mazo de tarjetas |
| `--tenant` | La empresa: su dueño, su administrador, y sus miembros como [tú digas](#lo-que-puede-hacer-tu-equipo-con-una-tabla) | Una factura, un paciente de una clínica |
| `--personal --tenant` | La persona que la creó, dentro de su empresa. El dueño de la empresa las ve todas | Los gastos que reporta cada empleado |

En un spec es `"personal": true` o `"tenant": true`, para todo el módulo o para una tabla.

**¿Cuál elijo?** Pregunta a quién le molestaría que otro vea la fila:

- A otro cliente: `--personal` si tu cliente es una persona, `--tenant` si es una empresa.
- A otro miembro del mismo equipo: agrega `--personal` a `--tenant`.
- A nadie, porque todos leen lo mismo: solo `--member-access=read`. Toda cuenta ve las filas, y solo el administrador las cambia.

#### Lo que puede hacer tu equipo con una tabla

Con `--tenant`, el dueño y el administrador de la empresa hacen todo. Lo que hace la gente que invitan (el rol **Miembro**) lo dices tú, con `--member-access`:

| Escribes | Un miembro de la empresa | Ejemplo |
|---|---|---|
| Nada, o `--member-access=read` | Ve las filas y no cambia nada | La lista de precios de la tienda |
| `--member-access=edit` | Ve, crea y edita. No borra | Los pedidos, los clientes |
| `--member-access=full` | Todo, también borrar | Las notas del equipo |
| `--member-access=none` | No ve la tabla | Los salarios, los costos |

En un spec es `"memberAccess": "edit"`, para todo el módulo o para una tabla. Al terminar, el generador dice quién ve cada tabla, y te avisa si un miembro ve una tabla pero no la otra de donde sus formularios escogen.

**¿Cuál elijo?** Piensa en un día normal: si un miembro no podría trabajar sin eso, `edit`. Si borrar por error haría daño, nunca `full`. Si no lo sabes, no escribas nada: ver es seguro, y después puedes abrir más.

> **Lo puedes cambiar después.** Lo que eliges aquí se da **una sola vez**, la primera vez que la aplicación arranca con la tabla. Desde ahí manda la pantalla: entra como super admin y abre Plataforma › Roles › Miembro, marca lo que puede hacer un miembro y guarda. Se aplica al instante.

**Una empresa nunca ve las filas de otra**, elijas lo que elijas. Y en una aplicación sin empresas no se da nada de esto: el generador lo escribe con `grantMembers`, que solo cuenta [con empresas](../modules/roles-and-permissions.md#3-cómo-funciona-por-dentro).

#### Cuántas permite un plan

`--plan-limit=orders_per_month` cuenta cada fila nueva contra el plan de quien la crea (la empresa, cuando hay empresas). En un spec es `"planLimit": "orders_per_month"`, en la tabla.

| El nombre termina en | Qué cuenta | Ejemplo |
|---|---|---|
| `_per_day`, `_per_week`, `_per_month` | Cuántas se crean en ese tiempo. Borrar una no la devuelve | `orders_per_month` |
| Nada de eso | Cuántas existen ahora. Borrar una devuelve su lugar | `brands`, `projects` |

El generador lo pone en la ruta que crea una y en la que crea muchas a la vez, así el plan no se puede saltar. Solo cuentan las filas que se guardan, y una lista que no cabe se rechaza entera. Te quedan dos cosas: darle un número al límite en cada plan (un plan sin él **no tiene límite**), y tener encendido el módulo `billing`, porque es el que sabe el plan de cada cliente.

**Qué escribe `--personal` por ti.** Una persona no puede llegar a las filas de otra ni por el id, ni con un filtro, ni por las rutas masivas, ni con el cuerpo:

- **Los permisos.** El cliente tiene los cinco de la tabla, solo para sus propias filas (`grantOwn: ["client"]`; mira [el scope `own`](../modules/roles-and-permissions.md)), y el administrador los tiene para todas.
- **El dueño de una fila.** Es quien la crea, diga lo que diga el cuerpo, y nunca cambia (`.setOwnerField("user_id")` en las rutas).
- **Los enlaces.** Una tarjeta solo puede apuntar a un mazo de la misma persona. El mazo de otra recibe la misma respuesta que uno que no existe: `400`, `invalid_reference`. Por eso una tabla que apunta a una personal también debe ser personal.
- **La privacidad.** Las filas van en la exportación de la cuenta, y cerrar la cuenta las borra (`personalEntities` en el módulo; mira [Privacidad](../modules/privacy.md)).
- **Una prueba con dos personas**, dentro de la prueba que el generador escribe para la tabla.

Un endpoint extra también tiene los permisos de su tabla (otros: `grantTo` en la especificación, o `--grant-to=admin`). Su regla la escribes tú: cuando `viewer.scope` es `"own"`, lee y cambia solo las filas cuyo `user_id` es `viewer.userId`. El generador deja esa nota en el servicio.

#### Fechas, y campos con valores fijos

| Escribes | La persona ve | Qué se guarda |
|---|---|---|
| `born:date` | Un día, sin hora | `2026-01-31`: un día del calendario, el mismo en cualquier zona horaria |
| `starts:datetime` | Un día y una hora, en la zona horaria de la persona | Un instante |
| `status:options=pending/paid/shipped` | Una lista para elegir. **El programa decide** los valores | El valor mismo |
| `kind:list=PET_KIND` | Una lista para elegir. **Quien maneja el SaaS decide** las opciones, en la pantalla de las listas | El código de la opción |

`?` y `!` van antes del `=`: `kind:list?=PET_KIND`. Una `list` vive en el módulo `udc`: si está apagado, el generador lo enciende en cada archivo de configuración del proyecto y lo dice.

**¿Cuál elijo?** Pregunta quién cambia la lista, y qué pasa cuando cambia:

- El código hace algo distinto con cada valor (un pedido pagado se envía): `options`. Un valor nuevo necesita código nuevo de todas formas.
- Solo clasifica, y mañana alguien quiere otro (tipos de mascota, motivos de una visita): `list`. Nadie necesita una versión nueva del programa. Mira [UDC](../modules/platform.md#udc-unit-dynamic-central).
- Cada empresa tiene los suyos (sus categorías, sus sucursales): ninguno de los dos. Es una tabla con `--tenant`, y el campo apunta a ella (`--belongs-to`), así una empresa nunca ve los de otra.

Un valor que no está en el conjunto responde `400` con `data.errors[]` (`invalid`, con lo permitido), y también un día que no existe (`2026-02-30`). La base de datos no rechaza nada por sí sola: la revisión está en el repositorio, así que también corre en las rutas masivas. El contrato lleva `enum` o `x-list`, y el front end dibuja con eso el control correcto.

#### Valores que no se repiten

`!` después del tipo (`number:string!`) significa que **no hay dos filas con el mismo valor**. No significa «obligatorio»: todo campo es obligatorio salvo que lleve `?`.

| La tabla | Dos filas con el mismo valor |
|---|---|
| De la aplicación (nada) | Nunca |
| `--tenant` | Nunca en la misma empresa. Dos empresas pueden tener las dos la factura `A-1` |
| `--personal` | Nunca para la misma persona |
| `--personal --tenant` | Nunca para la misma persona en la misma empresa |

Una fila borrada devuelve su valor: quien borra al paciente «Toby» puede crear otro «Toby». Un valor repetido responde `409` con `data.errors[]` (`duplicate`) en ese campo, y nunca dice que otra empresa lo tiene.

**¿Cuál elijo?** Casi siempre `!`. Cuando el valor es una dirección que cualquiera puede abrir (`miapp.com/p/oferta-verano`), tiene que ser distinto en toda la aplicación: escribe `"unique": "everywhere"` en una [spec](../modules/openapi-and-generator.md). En ese caso una fila borrada conserva su valor, así un enlace viejo nunca abre la página de otra persona.

`!` se rechaza en `options`, `list` y `boolean` (habría una sola fila por cada valor) y en `text` y `json` (demasiado largos; usa `string`). Para varias columnas juntas usa `indexes` en la spec: `{ "fields": ["branch", "number"], "unique": true }`.

**Cómo funciona.** La tabla lleva la columna `scope_key`, que la base de datos llena con la empresa o la persona, y con `NULL` cuando la fila está borrada. El índice único es `(scope_key, number)`. La migración lo escribe con `uniquePerOwner(...)`, y puedes usar la misma ayuda en una migración tuya.

En PowerShell de Windows, escribe el doble guion entre comillas: `npm run tenshi '--' generate ...`.

**Configuración.** `MODULES` (un booleano por módulo) y `UDC.TYPES` están en [CONFIGURATION.md](../CONFIGURATION.md). Los módulos generados son `enabledByDefault: true`.

### Agregar una columna a una tabla que ya tienes

`generate entity` agrega una **tabla** nueva. Para una **columna** nueva cambias tres archivos y un comando escribe la migración. Ejemplo: las alergias de un cliente.

**1. La entidad**, `src/entity/Customer.ts`. Si la tabla puede tener filas, la columna necesita `nullable` o un valor por defecto:

```ts
@Column({ type: "varchar", length: 255, nullable: true, default: null })
allergies: string | null;
```

**2. El DTO**, `src/modules/<module>/dtos/CustomerDTO.ts`: una línea para leerla y otra para responderla.

```ts
entity.allergies = source.allergies;     // en buildEntity
allergies: entity.allergies,             // en entityToResponse
```

Si es obligatoria, agrégala a `src/modules/<module>/validations/CustomerValidations.ts`. Si la gente ordena o filtra por ella, agrégala al `defineListSpec` de las rutas.

**3. La migración y el contrato:**

```bash
npm run migration:generate -- AddAllergiesToCustomer   # escribe la diferencia entre tus entidades y la base de datos
npm run migration:run
npm run contract
```

Lee la migración antes de correrla. Puede que también cambie una llave foránea por la misma con otro nombre: es el nombre que le da TypeORM, y no se pierde nada.

**4. Las pantallas.** En la carpeta de la web:

```bash
npx tsx scripts/tf.ts contract sync --from=../my-app
npx tsx scripts/tf.ts generate feature customer --spec=.tenshi-frontend/specs/customer.json
```

La lista, el formulario y el detalle reciben el campo nuevo. Lo que escribiste a mano queda como está, y también los textos: agrega el nombre del campo en `columns` y `fields` de `src/features/customer/messages/`, en cada idioma.

**Nunca edites una migración que ya corrió**: las otras computadoras y tu servidor no recibirían el cambio. Escribe una nueva.

### Nombres para las personas: `labels` y `texts`

La pantalla de los roles muestra «Crear tareas», no `task.create`. El generador escribe ese nombre y una descripción por cada permiso, en inglés y en cada idioma activo del proyecto (`PREFERENCES.LANGUAGES`, mira [Idiomas](../modules/i18n.md)). En el spec solo dices dos cosas:

```json
{
  "module": "tasks",
  "tables": [{
    "name": "Task",
    "fields": ["title:string"],
    "labels": { "en": "tasks", "es": "tareas", "pt-BR": "tarefas", "zh-CN": "任务", "ja": "タスク" }
  }],
  "endpoints": [{
    "table": "Task", "name": "complete", "method": "POST",
    "texts": { "es": { "name": "Completar tareas", "description": "Marcar una tarea como hecha." } }
  }]
}
```

- `labels` es el **plural** de la tabla en cada idioma. Con eso el generador escribe los cinco permisos del CRUD («Crear tareas», «Editar tareas»...). Sin `en` lo toma del nombre de la tabla.
- `texts` es el nombre (hasta 80 caracteres) y la descripción (hasta 500) del permiso de un endpoint, o de un permiso extra.
- **Lo que no pongas igual funciona:** el texto queda en inglés bajo el comentario `// TODO translate`. Busca ese comentario para encontrar lo pendiente:

```ts
texts: {
    en: { name: "Create tasks", description: "Create tasks." },
    es: { name: "Crear tareas", description: "Crear tareas." },
    // TODO translate
    ja: { name: "Create tasks", description: "Create tasks." },
},
```

**¿Cuál elijo?** Da `labels` en cada idioma que encendiste: es una palabra por idioma. Escribe `texts` cuando un endpoint tiene un nombre propio («Completar tareas»), porque ningún patrón puede adivinarlo.

### 3.1 Una página de una lista con sus números: `enrichPage`

Un adaptador (`IAdapterFromBody`) puede implementar `enrichPage(rows, entities)`. `GenericController.getAll` lo llama una sola vez con la página completa, después de leer las filas, y el adaptador agrega los campos extra con consultas agrupadas (`GROUP BY` sobre los ids de la página), nunca una consulta por fila. `OrganizationDTO` lo usa para agregar `members_count`, `plan_code`, `plan_name`, `subscription_status` y `credit_balance`; `PlanController` hace lo mismo con `active_subscribers` y `trial_subscribers`.

## 4. Por qué se hizo así

- **Una declaración por módulo.** Antes, una función estaba repartida entre el archivo de la aplicación, la lista de entidades, la lista de migraciones y el archivo de permisos. Ahora `defineModule` es el único lugar; la aplicación, la CLI y las pruebas leen la misma lista. Mira el [ADR 0008](../adr/0008-modules-as-single-source-of-truth.md).
- **Primero el generador.** Un módulo escrito a mano cuesta más tokens y tiene más errores que uno que el generador escribe con sus pruebas incluidas. La regla es: genera, luego adapta. Mira el [ADR 0019](../adr/0019-generator-first.md).
- **Instalado no es encendido.** Un módulo apagado conserva sus tablas, así que volver a encenderlo no pierde nada, y los derechos de privacidad del usuario siguen alcanzando sus datos. El costo: encenderlo por primera vez necesita `setup` y un reinicio.
- **El framework nunca importa `src/`.** La composición se encuentra por una convención de rutas, así que el framework sigue siendo reutilizable. Mira el [ADR 0001](../adr/0001-framework-and-app-split.md).
- **Migraciones idempotentes en una carpeta por módulo**, así un módulo que nunca se enciende nunca crea una tabla.

La alternativa descartada fueron los «feature flags» (interruptores de función: `AI.ENABLED`, `PAYMENTS.ENABLED`...) repartidos en cada sección. Se eliminaron: vivían en muchos lugares y podían contradecir lo que estaba instalado.

## 5. Qué protege

- **Una composición rota falla al arrancar**, con el texto de lo que hay que cambiar (`ModuleConfigurationError`), en vez de fallar en la primera petición.
- **Los datos nunca se borran por accidente.** Apagar conserva los datos; solo `module purge` borra, con una confirmación escrita y un respaldo antes.
- **Sin caminos de código ocultos.** Las rutas de un módulo apagado responden 404 aunque el proceso todavía las tenga montadas.
- **El generador escribe los valores seguros por defecto:** acciones auditadas, permisos con `grantTo` explícito, migraciones idempotentes, clases `RuleError`, un encabezado en cada archivo. `test/unit/Conventions.test.ts` revisa el estándar.
- **Errores comunes que evita:** un módulo registrado antes de aquel del que depende; una migración que falla en la segunda ejecución; un permiso que nadie recibió.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|---|---|
| `test/unit/ModuleRegistry.test.ts` | `defineModule` (`refuses what cannot work, with a clear message`), `the rules of MODULES` (`a module that needs one that is off (or unknown) cannot start...`, `loads the core, the enabled and the installed modules, dependencies first`), y `the routes of a module answer 404 while it is off (no restart)`. |
| `test/integration/Modules.test.ts` | `modules: installed only when on, turned off without losing data, and their data deleted only by the purge`: `a module that is off and was never installed: its migrations are not loaded...`, `the purge refuses: a core module, a module that is on...`, `with the confirmation: a backup first...`. |
| `test/e2e/HotReload.e2e.test.ts` | `A1 modules: one turned off answers 404 at once and works again when it is on; one that others need is never turned off`, y `turning on a module this process did not load at start needs a restart`. |
| `test/unit/ModuleGenerator.test.ts` | `planModule` (`plans the twelve files in the folders of Tenshi`), `writeModule and registerModule` (`writes the files and keeps the ones that exist`, `registers the module in APP_MODULES once`). |
| `test/e2e/ModuleGenerator.e2e.test.ts` | `every generated file compiles with the Tenshi of today`, `the migration runs again without harm`, `its routes are in the OpenAPI document...`. |
| `test/e2e/PersonalGenerator.e2e.test.ts` | Las tablas de cada persona: `nobody reaches the rows of another person: by id, by a filter, by the body or through a deck`. |
| `test/e2e/SpecGenerator.e2e.test.ts` | La especificación de varias tablas con relaciones 1-N y N-N: compila, la migración corre dos veces y las pruebas generadas pasan. |
| `test/unit/TenshiCli.test.ts` | Cómo `npm run tenshi` delega cada comando. |

## 7. Para entrevistas

**P:** ¿Cuál es la diferencia entre que un módulo esté *encendido* (enabled) y que esté *instalado* (installed)?
**R:** Encendido es el deseo (`MODULES`); instalado es el hecho (sus tablas existen y sus migraciones corrieron). El arranque carga entidades y migraciones solo de los módulos que están encendidos o instalados, así que encender necesita `setup` y un reinicio la primera vez, pero apagar es instantáneo y conserva los datos.

**P:** ¿Por qué las rutas de un módulo apagado responden 404 en vez de quitarse?
**R:** Los routers se montan una sola vez al arrancar, detrás de una compuerta que lee `MODULES` en cada petición. Eso permite la recarga en caliente sin reconstruir la aplicación Express.

**P:** ¿Por qué `tenshi/` no puede importar desde `src/`?
**R:** Para que cualquier proyecto pueda reutilizar el framework. La aplicación le dice al framework cuáles son sus módulos mediante una convención (`src/appModules.ts`), y una prueba de arquitectura falla si un archivo del framework importa código de la aplicación.

**P:** ¿Qué te da `--dry-run` y por qué sirve en un equipo?
**R:** Imprime los archivos que el generador escribiría y no escribe ninguno. Revisas el plan (y puedes correr el comando en una rama de prueba) antes de tocar el repositorio; además vuelve seguro al generador para hacer demos.

**P:** ¿Cómo borras los datos de un módulo de forma segura?
**R:** Apágalo, asegúrate de que nada dependa de él y luego ejecuta `module purge <name> --confirm="delete <name>"`. Primero hace un respaldo en un archivo `.sql` y se niega en los casos peligrosos.

## 8. Pruébalo tú

1. Imprime el plan sin escribir nada y luego comprueba que el repositorio no cambió:

   ```bash
   npm run tenshi -- generate module Widget --fields="title:string!,qty:int" --dry-run
   git status --short
   ```

   Deberías ver los archivos listados en la sección 2, más la línea de registro y `Dry run: nothing was written.`; `git status` no muestra ningún archivo nuevo.
2. Ejecuta lo mismo con el ejemplo de especificación y cuenta las tablas:

   ```bash
   npm run tenshi -- generate --spec automation/specs/examples/task-list.json --dry-run
   ```

3. Lee las reglas del registro en una prueba, sin base de datos:

   ```bash
   npx jest test/unit/ModuleRegistry.test.ts --coverage=false
   ```

   Observa `a module that needs one that is off (or unknown) cannot start, and the text says what to change`.

---
**Anterior:** [Capas y una petición de principio a fin](request-lifecycle.md) · **Siguiente:** [Autenticación y OAuth](../modules/auth.md) · **Índice:** [Índice de la documentación](../README.md)
