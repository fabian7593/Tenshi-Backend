# Primeros pasos

> English: [docs/en/GETTING-STARTED.md](../en/GETTING-STARTED.md) · [Volver al README](../../README.es.md) · [Índice de la documentación](README.md)

Esta guía te lleva desde cero hasta una API en marcha, y después a tu primera funcionalidad, paso a paso. Puedes hacer el trabajo **a mano** (con la CLI) o **con un LLM** (Claude Code u otro parecido); las dos formas usan el mismo generador, así que el resultado es el mismo.

**El camino más corto, con Claude Code:** en una carpeta vacía, escribe estas dos líneas y después di qué quieres construir («quiero un SaaS para barberías»). Pregunta, descarga e instala todo, con la web de Tenshi o solo este backend. Mira [Las skills](SKILLS.md#instala-el-plugin).

```text
/plugin marketplace add fabian7593/Tenshi-Backend
/plugin install tenshi@tenshi
```

## Contenido
- [1. Qué necesitas](#1-qué-necesitas)
- [2. Instala MariaDB (si no la tienes)](#2-instala-mariadb-si-no-la-tienes)
- [3. Clona e instala](#3-clona-e-instala)
- [4. Instala el proyecto: `npm run tenshi init`](#4-instala-el-proyecto-npm-run-tenshi-init)
- [5. Configura a mano (sin el instalador)](#5-configura-a-mano-sin-el-instalador)
- [6. Arranca la API](#6-arranca-la-api)
- [7. Tus primeras peticiones](#7-tus-primeras-peticiones)
- [8. Dos formas de construir: a mano o con un LLM](#8-dos-formas-de-construir-a-mano-o-con-un-llm)
- [9. Construye una funcionalidad con una spec (el módulo Task)](#9-construye-una-funcionalidad-con-una-spec-el-módulo-task)
- [10. Errores comunes y cómo arreglarlos](#10-errores-comunes-y-cómo-arreglarlos)
- [11. Ahora la web](#11-ahora-la-web)

## 1. Qué necesitas

| Herramienta | Versión | Compruébala con |
|------|---------|------------|
| Node.js | 22.13 o más nueva (el CI corre 22, 24 y 26) | `node --version` |
| npm | el que viene con Node | `npm --version` |
| Git | cualquiera reciente | `git --version` |
| MariaDB | 11.7 o más nueva (las pruebas corren en 11.8). Los vectores necesitan 11.7+ | `mariadb --version` |
| *o* MySQL | 8.0 o más nueva (sin vectores) | `mysql --version` |
| *o* PostgreSQL | 14 o más nueva | `psql --version` |
| *o* SQL Server | 2022 o más nueva | `SELECT @@VERSION;` en tu cliente |

Solo hace falta una base de datos. Si no tienes una razón para elegir otra, usa MariaDB; para decidir, y para los pasos de PostgreSQL y SQL Server, mira [Elegir la base de datos](DATABASES.md).

## 2. Instala MariaDB (si no la tienes)

Elige una opción. Anota el **puerto**, el **usuario** y la **contraseña** que elijas.

**Windows.** Descarga el MSI de MariaDB Server 11.8 desde <https://mariadb.org/download/>, ejecútalo, elige
una contraseña de root y deja el puerto `3306`. Si usas WAMP, su MariaDB normalmente escucha en `3307` con el usuario
`root` y sin contraseña; XAMPP usa `3306`.

**macOS** (Homebrew):

```bash
brew install mariadb
brew services start mariadb
```

**Debian / Ubuntu.** El paquete de tu distribución puede ser más viejo que 11.7. Primero agrega el repositorio
oficial (instrucciones en <https://mariadb.org/download/?t=repo-config>) y luego:

```bash
sudo apt update
sudo apt install mariadb-server
sudo systemctl enable --now mariadb
```

**Docker** (cualquier sistema). Pon la contraseña en un archivo para que nunca aparezca en el historial de tu shell:

```bash
# mariadb.env  (nunca lo subas al repositorio)
MARIADB_ROOT_PASSWORD=<choose-a-password>
```

```bash
docker run -d --name tenshi-mariadb -p 3306:3306 --env-file mariadb.env mariadb:11.8
```

**Un usuario para Tenshi (recomendado).** Abre el cliente (`mariadb -u root -p`) y ejecuta:

```sql
CREATE USER 'tenshi'@'localhost' IDENTIFIED BY '<choose-a-password>';
GRANT ALL PRIVILEGES ON `tenshi`.* TO 'tenshi'@'localhost';
```

Con ese permiso, `npm run setup` puede crear la base de datos `tenshi` por sí solo. El nombre del `GRANT` es el de tu base de
datos: si le das otro al instalador (`--db-name=my_app`), escribe ese aquí.


## 3. Clona e instala

```bash
git clone https://github.com/fabian7593/Tenshi-Backend.git my-app
cd my-app
git remote rename origin tenshi     # `origin` queda libre para el repositorio de tu producto
npm ci
```

`npm ci` instala exactamente las versiones de `package-lock.json`. Algunos paquetes pesados y opcionales (el runtime del modelo local de «embeddings», el cliente de Redis, tus, los lectores de PDF) son *dependencias opcionales*: solo se usan cuando activas la función que los necesita.

## 4. Instala el proyecto: `npm run tenshi init`

```bash
npm run tenshi init
```

El instalador hace una pregunta a la vez y siempre te recomienda una respuesta. Cuando termina, tienes un proyecto que funciona. Esto es lo que hace:

1. te hace la **primera pregunta, un atajo** que elige los módulos por ti (la tabla de abajo);
2. te pide la identidad del proyecto (nombre, y en una línea qué hace el producto: sin empresas, la IA se limita a eso);
3. te pide la base de datos (tipo, host, puerto, nombre, usuario) y después la **contraseña en un campo oculto**;
4. con «Elegir uno por uno» te pregunta qué módulos opcionales quieres (sus dependencias se activan por ti); luego qué tipo de SaaS es (un SaaS normal con una cuenta por persona, o uno con empresas: ver [Elige la forma de tu producto](PRODUCT-SHAPES.md)), proveedores de pago, proveedor de IA y créditos, «embeddings» (te avisa del costo), driver de caché, almacenamiento de archivos y proveedor de correo;
5. te pregunta **qué entornos** quieres tener como archivos (`local`, `dev`, `staging`, `prod`);
6. te pide el correo del super administrador y una contraseña oculta;
7. escribe un `tenshi-config.json` **pequeño** (el núcleo y lo que elegiste, sin ningún secreto), un `tenshi-config.<entorno>.json` por cada entorno y un archivo `.env` (lo que escribiste, más llaves aleatorias para los tokens y el cifrado; `CHANGE_ME` donde solo tú tienes el valor, como la API key de un proveedor: hasta que lo escribas, Tenshi lo trata como faltante, así que ese proveedor no se ofrece y `npm run tenshi config check` lo nombra);
8. ejecuta `npm run setup`, que crea la base de datos, corre las migraciones y crea el super administrador;
9. imprime los siguientes pasos.

### Los atajos (presets)

Si tu producto tiene empresas es una pregunta aparte, que se hace después del atajo: lee [Elige la forma de tu producto](PRODUCT-SHAPES.md) antes de responderla.

| Atajo | Qué prende (además del núcleo: login, usuarios, roles, auditoría, privacidad) | `--preset=` |
|-------|-------------------------------------------------------------------------------|-------------|
| **Básico** | correo, notificaciones, las preferencias de cada persona (idioma, tema, qué avisos quiere) y el documento OpenAPI | `basic` |
| **SaaS** | Básico, más facturación (planes, suscripciones), pagos y organizaciones. Igual pregunta single o multi tenancy: **multi-tenant siempre es opcional** | `saas` |
| **SaaS con IA** | SaaS, más `ai`, `credits` (uso por usuario), `prompts`, `rag` (respuestas a partir de sus documentos) y `uploads` (sus archivos PDF y Word) | `saas-ai` |
| **Elegir uno por uno** | nada: cada módulo es una pregunta (lo que el instalador siempre hizo) | `custom` |

Lo que un módulo necesita también se prende (pagos necesita facturación y la cola, por ejemplo) y el instalador lo dice. Lo mismo pasa con `--tenancy=multi` (o al elegir una forma con empresas): prende `organizations`, con lo que necesita, incluso con el atajo Básico o el de uno por uno; si el proyecto no tiene ese módulo se detiene con un mensaje claro. El documento OpenAPI solo está abierto en desarrollo; en producción solo se entrega a quien tenga el permiso `openapi.read` (`OPENAPI.PRODUCTION: "protected"`), nunca al público.

### Una configuración pequeña, un archivo por entorno

El `tenshi-config.json` que escribe tiene **solo el núcleo y los módulos que elegiste**: lo demás usa los valores por defecto del framework, así que un proyecto Básico tiene un archivo de menos de la mitad del tamaño del ejemplo. Para prender un módulo después, agrega su línea a `MODULES` (o ejecuta `npm run tenshi module enable <nombre>`), agrega su sección solo si quieres valores distintos de los de por defecto, y ejecuta `npm run setup`; `npm run tenshi config check` te dice qué falta.

Cada entorno que elijas recibe `tenshi-config.<entorno>.json` (sin secretos, así que lo subes a git; `tenshi-config.local.json` es el que git ignora). `TENSHI_ENV=staging` hace que el servidor lea el archivo de staging, y `npm run tenshi config check -- --env=staging` lo revisa en tu pipeline sin imprimir ningún valor. Mira [Configuración](CONFIGURATION.md#un-archivo-por-entorno) y [Despliegue](DEPLOYMENT.md#un-archivo-de-configuración-por-entorno).

Es **idempotente**: las mismas respuestas no cambian nada. Nunca reemplaza un `tenshi-config.json` distinto, salvo que pases `--force` (y entonces guarda una copia `tenshi-config.json.bak-<date>`).

**Sin preguntas** (CI, scripts, un LLM): da las respuestas como opciones o como un archivo.

```bash
npm run tenshi init -- --yes --name=my-app --db-type=mariadb --db-host=localhost --db-port=3306 --db-name=my_app --db-user=tenshi --preset=saas --environments=local,prod --tenancy=single
npm run tenshi init -- --answers=./answers.json --yes     # mira automation/specs/init-answers.example.json
npm run tenshi init -- --help                              # todas las opciones
```

**Otros puertos, o una web en otro lugar.** `--port=3100` cambia el puerto del servidor, y `--web-url=http://localhost:3101` dice dónde corre la web. Todas las direcciones de la configuración los siguen: los enlaces de los correos, el regreso de los pagos y los orígenes que CORS permite. Con solo el backend, da la dirección de tu propia web o app en `--web-url`: ahí se abren los enlaces de los correos.

**Tu zona horaria.** `--timezone=America/Costa_Rica` es el reloj de todas las fechas que leen las personas, en la web, los correos y los reportes. La instalación con preguntas propone la de tu computadora. Sin preguntas y sin la opción queda en UTC, y en América un registro guardado por la noche aparece con la fecha del día siguiente. Para cambiarla después: `PLANS.TIMEZONE` (sin reiniciar).

**En un clon recién bajado**, el repositorio ya trae un `tenshi-config.json` de ejemplo, así que la primera corrida sin preguntas se detiene y pide `--force`. Agrégalo esa primera vez: el ejemplo queda guardado como `tenshi-config.json.bak-<date>`. La corrida con preguntas simplemente te lo pregunta.

**Ninguna opción recibe un secreto.** `--db-password` y cualquier cosa como `--*token*` o `--*api-key*` se rechazan, y también un archivo de respuestas que contenga alguno. Las contraseñas se escriben en el campo oculto, o se leen de `TENSHI_DB_PASSWORD` y `TENSHI_SUPER_ADMIN_PASSWORD` del entorno, o las escribes tú en `.env` (que git ignora).

> **En PowerShell de Windows**, escribe el doble guion entre comillas en cada comando que lo tenga: `npm run tenshi '--' config check`. Algunas versiones de npm se lo comen sin ellas, y entonces las opciones no llegan.

Lee a continuación: [Módulos y el generador](core/modules-and-generator.md), [CONFIGURATION](CONFIGURATION.md).

## 5. Configura a mano (sin el instalador)

Si te saltaste `npm run tenshi init`, el archivo de desarrollo `tenshi-config.json` espera MariaDB en `localhost:3306`, usuario `root`, **contraseña
vacía**, base de datos `tenshi`. Si ese es tu caso, sáltate este paso.

Si no, define variables de entorno **en la terminal donde vas a correr Tenshi**. Estas sobrescriben el archivo
y así nunca escribes una contraseña en un archivo que va al repositorio.

bash / zsh (macOS, Linux, Git Bash):

```bash
export TENSHI_DB_PORT=3306
export TENSHI_DB_USER=tenshi
read -s -p "Database password: " TENSHI_DB_PASSWORD && export TENSHI_DB_PASSWORD && echo
```

PowerShell (Windows):

```powershell
$env:TENSHI_DB_PORT = "3306"
$env:TENSHI_DB_USER = "tenshi"
$env:TENSHI_DB_PASSWORD = Read-Host "Database password"
```

`read -s` y `Read-Host` te piden la contraseña, así que no queda guardada en el historial de tu shell. Las
variables viven solo en esa terminal. Otras variables: `TENSHI_DB_HOST`, `TENSHI_DB_NAME`, `TENSHI_DB_TYPE`
(mira [CONFIGURATION](CONFIGURATION.md#db)).

> ¿Quieres algo permanente? Copia `tenshi-config.json` a `tenshi-config.dev.local.json` (git ignora
> `tenshi-config.*.local.json`), cambia ahí `DB` y define `TENSHI_CONFIG=tenshi-config.dev.local.json`.

### Crea la base de datos: `npm run setup`

```bash
npm run setup
```

Hace cuatro cosas e imprime cada una:

1. revisa el servidor de base de datos y **crea la base de datos** si falta (en una terminal te pregunta
   antes; `npm run setup -- --yes` la crea sin preguntar; `--no-create` nunca la crea);
2. corre las **migraciones** pendientes (las tablas de Tenshi y las de tus módulos);
3. revisa las funciones opcionales (vectores cuando `MODULES.vector`);
4. crea el **super administrador** de `SUPER_ADMIN` si no existe.

Nunca imprime contraseñas. Ejecútalo otra vez cuando quieras: solo hace lo que falta.

**¿Por qué no crear las tablas al arrancar, como hacía la 1.x?** Cambiar el esquema automáticamente (`synchronize`)
puede borrar columnas y sus datos. Las migraciones son archivos que puedes leer, revisar y versionar. El arranque solo
comprueba que no haya ninguna pendiente.


## 6. Arranca la API

```bash
npm run dev
```

`npm run dev` ejecuta las fuentes en TypeScript y se reinicia cuando guardas un archivo. Lee `tenshi-config.json` y los secretos
de `.env`; con `TENSHI_ENV=staging` lee `tenshi-config.staging.json`. En otra terminal:

```bash
curl http://localhost:3000/health
# {"status":"ok"}
curl http://localhost:3000/ready
# {"status":"ready","checks":{"database":"up"}}
```

`/health` dice que el proceso está vivo; `/ready` también revisa la base de datos. Otras formas de arrancar:

| Comando | Qué ejecuta |
|---------|--------------|
| `npm run dev` | las fuentes, con recarga al cambiar archivos (desarrollo) |
| `npm run start:ts` | las fuentes, sin recarga |
| `npm run build && npm start` | la app compilada en `build/` (lo que corre en producción) |
| `npm run start:cluster` | varios procesos: pm2 si está instalado, el cluster nativo de Node si no (mira [DEPLOYMENT](DEPLOYMENT.md)) |

## 7. Tus primeras peticiones

La mayoría de las rutas necesitan dos encabezados:

- `x-api-key`: el valor de `TENSHI_SECRET_API_KEY` en tu `.env`. Lo creó el instalador. (Sin el instalador:
  `SERVER.SECRET_API_KEY` en `tenshi-config.json`.);
- `Authorization: Bearer <access_token>`: el token de un inicio de sesión.

**Inicia sesión** como super administrador. El correo es `SUPER_ADMIN.USER_EMAIL` en `tenshi-config.json`; la contraseña es la que
escribiste en el instalador, guardada como `TENSHI_SUPER_ADMIN_PASSWORD` en `.env`. (Sin el instalador: `SUPER_ADMIN.PASSWORD` en
`tenshi-config.json`.)

```bash
curl -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -H "x-api-key: <your-api-key>" \
  -d '{"email":"admin@example.com","password":"<your-password>"}'
```

La respuesta trae `data.access_token` y `data.refresh_token`. Ahora **lista los usuarios**:

```bash
curl http://localhost:3000/user/get_all \
  -H "x-api-key: <your-api-key>" \
  -H "Authorization: Bearer <access_token>"
```

**Postman.** Importa `Tenshi.postman_collection.json` y `Tenshi.postman_environment.json` (los dos están en la
raíz), selecciona el entorno «Tenshi local», llena `secret_api_key`, `super_admin_password` y, después del
inicio de sesión, `auth_jwt`.

**Lee los correos sin enviar ninguno.** Para probar el registro en tu computadora necesitas el enlace del correo que confirma la
cuenta. Esto guarda cada correo en un archivo en vez de enviarlo:

```bash
npm run tenshi config set -- EMAIL.PROVIDER=outbox
```

Vuelve a arrancar la API. Cada correo es un archivo de `.tenshi/outbox/`: ábrelo en el navegador y haz clic en su enlace. Antes de
publicar, elige un proveedor real ([Notificaciones y correo](modules/notifications-and-email.md)).



## 8. Dos formas de construir: a mano o con un LLM

Las dos formas terminan en los mismos comandos. El LLM solo decide contigo *qué* construir y escribe la regla de negocio; un script escribe todo lo repetitivo.

| | Forma A: a mano (CLI) | Forma B: con un LLM |
|---|---|---|
| Tú ejecutas | `npm run tenshi generate module <Name>` o `generate --spec <file>` | Describes la funcionalidad en el chat |
| El LLM | no hace falta | lee `AGENTS.md` y las skills de `.claude/skills/`, te entrevista, escribe la spec y ejecuta el generador |
| Regla de negocio | la escribes tú en el `TODO` del servicio | la escribe el LLM, con sus pruebas |
| Sirve para | aprender, módulos pequeños, scripts | funcionalidades grandes, muchas tablas, arranques rápidos |

**Forma A, la CLI.** Una tabla desde flags, muchas tablas desde una spec:

```bash
npm run tenshi generate module Invoice --fields="number:string!,total:number,note:text?" --dry-run   # primero mira
npm run tenshi generate module Invoice --fields="number:string!,total:number,note:text?"
npm run tenshi generate -- --spec ./my-feature.json        # varias tablas, relaciones, endpoints extra
npm run tenshi generate entity tasks Label --belongs-to=Task    # agrega una tabla a un módulo que ya existe
npm run tenshi generate endpoint tasks Task archive --method=POST
npm run tenshi module status                               # qué módulos están activos, instalados, con datos
npm run tenshi map                                         # .tenshi/map.md: el proyecto en un solo archivo
npm run tenshi config set -- TENANCY.SEATS=false --dry-run # cambia una clave de la configuración, revisada antes de escribirla
npm run tenshi plans -- apply --file=plans.json --dry-run  # los planes, precios, cupones y créditos desde un archivo
```

**El mapa del proyecto.** `npm run tenshi map` escribe `.tenshi/map.md` (y `.tenshi/map.json`): de cada módulo, sus archivos principales, sus rutas con quién puede llamarlas (`public`, `login` o un permiso), sus eventos, sus tablas y sus pruebas. Una persona o un LLM lee primero ese archivo y abre solo los archivos que señala, en vez de buscar en todo el proyecto, y eso ahorra muchos tokens. Se genera desde el registro de los módulos y el documento OpenAPI, así que no puede decir nada que el código no diga; ejecútalo otra vez después de agregar o cambiar un módulo, una ruta o una tabla (una prueba falla cuando el mapa está viejo, como pasa con el contrato).

El generador nunca sobrescribe un archivo (los que ya existen se reportan como `kept`). Después de escribir, ejecuta `npm run contract` y las pruebas que escribió; usa `--no-contract` o `--no-tests` para saltártelos, y `--dry-run` para no escribir nada.

**Forma B, un LLM.** Abre el proyecto con Claude Code (u otro agente que lea `AGENTS.md`). El agente **lee primero `.tenshi/map.md`** y solo después abre archivos. El repositorio trae estas skills:

| Skill | Úsala para |
|---|---|
| `tenshi-new` | empezar desde una idea: pregunta, recomienda las opciones, descarga Tenshi y la web si las quieres, e instala. Viene con el plugin |
| `tenshi-advisor` | elegir el tipo de SaaS, los planes, los pagos y los módulos, con su porqué. No escribe nada |
| `tenshi-init` | instalar el proyecto (ejecuta `npm run tenshi init` por ti y nunca te pide una contraseña en el chat) |
| `tenshi-saas-shape`, `tenshi-billing-setup`, `tenshi-payments-setup`, `tenshi-ai-setup`, `tenshi-languages` | poner el modelo, los planes, los pagos, la IA y los idiomas respondiendo preguntas ([Las skills](SKILLS.md)) |
| `tenshi-feature` | construir una funcionalidad desde una conversación: spec, generador, regla de negocio, pruebas |
| `tenshi-module` | agregar o cambiar un módulo, una entidad o un endpoint |
| `tenshi-verify` | ejecutar typecheck, lint, pruebas y la revisión del contrato |
| `tenshi-upgrade` | traer una versión nueva de Tenshi a tu proyecto, o pasar un proyecto 1.x ([UPGRADING](UPGRADING.md)) |

Las cinco reglas de `AGENTS.md` son las mismas para una persona: primero el script, nunca un secreto en un comando ni en un archivo que va al repositorio, nunca borrar datos, imports por alias y `npm run contract` cuando cambia una ruta. Más en [Trabajar con Claude](WORKING-WITH-CLAUDE.md).

## 9. Construye una funcionalidad con una spec (el módulo Task)

Meta: listas de tareas, cada tarea pertenece a una lista, y una acción `complete` marca una tarea como hecha. El repositorio trae esta spec como ejemplo: `automation/specs/examples/task-list.json` (también tiene un JSON Schema, `automation/specs/tenshi-spec.schema.json`, para que tu editor pueda validarla y autocompletarla).

**1. Lee la spec.** Dos tablas, una relación, un endpoint extra:

```json
{
  "module": "tasks",
  "tables": [
    { "name": "TaskList", "fields": [ { "name": "title", "type": "string", "required": true, "unique": true }, "notes:text?" ] },
    { "name": "Task", "fields": [ { "name": "title", "type": "string", "required": true, "index": true }, { "name": "done", "type": "boolean" }, { "name": "due_date", "type": "date", "required": false } ] }
  ],
  "relations": [ { "type": "one-to-many", "parent": "TaskList", "child": "Task", "field": "list_id", "required": true, "onDelete": "CASCADE" } ],
  "endpoints": [ { "table": "Task", "name": "complete", "method": "POST", "path": "complete", "body": { "id": "int", "note": "string?" }, "response": { "id": "int", "done": "boolean" }, "audited": true } ]
}
```

**2. Mira antes de escribir:**

```bash
npm run tenshi generate -- --spec automation/specs/examples/task-list.json --dry-run
```

**3. Genera.** El comando escribe las entidades, una migración para todo el módulo, DTOs, validaciones, repositorios, servicios, controladores, rutas, el `defineModule`, las pruebas unit/integration/e2e y la línea en `src/appModules.ts`, y después ejecuta `npm run contract` y las pruebas que escribió:

```bash
npm run tenshi generate -- --spec automation/specs/examples/task-list.json
npm run setup        # corre la migración nueva (idempotente)
npm run dev
```

**4. Pruébalo.** Inicia sesión (sección 7), y luego crea una lista y una tarea. Todas las respuestas tienen el mismo sobre: `status`, `data`, `info`; mira los ejemplos reales en [Capas y una petición de punta a punta](core/request-lifecycle.md).

```bash
curl -X POST http://localhost:3000/tasklist/add -H "x-api-key: <your-api-key>" -H "Authorization: Bearer {{token}}" -H "Content-Type: application/json" -d '{"title":"Groceries"}'
curl -X POST http://localhost:3000/task/add -H "x-api-key: <your-api-key>" -H "Authorization: Bearer {{token}}" -H "Content-Type: application/json" -d '{"title":"Buy milk","list_id":1}'
```

**5. Escribe la regla de negocio.** El endpoint `complete` existe con un `TODO` en `src/modules/tasks/services/TaskService.ts`; mientras no lo escribas, responde 500 "not written yet" (con una referencia en el log). Reemplaza el `TODO` con tu regla y luego corre la prueba que el generador dejó como `it.todo`.

**6. Revisa todo:**

```bash
npm run typecheck && npm run lint
npx jest test/unit/Task.test.ts
npm run contract -- --check      # openapi.json, Postman y el cliente están al día
```

**Qué leer después:** [Módulos y el generador](core/modules-and-generator.md) explica cada archivo generado; [OpenAPI y el generador](modules/openapi-and-generator.md) explica el contrato; [Roles y permisos](modules/roles-and-permissions.md) explica las líneas `grantTo` del módulo generado.

**¿Quieres escribir un módulo a mano?** Puedes, pero empieza desde el generado: abre los archivos de `src/modules/tasks/` en este orden: `routers`, `controllers`, `services`, `repositories`, `dtos`, `validations` y `TasksModule.ts`. Ese es exactamente el orden de una petición (mira [Capas y una petición de punta a punta](core/request-lifecycle.md)).
## 10. Errores comunes y cómo arreglarlos

El arranque y `npm run setup` explican en una línea qué falló. Estos son los mensajes y qué hacer.

| Mensaje (el inicio) | Por qué | Qué hacer |
|---------------------|-----|------------|
| `Cannot reach the database server at <host>:<port> (ECONNREFUSED)` | MariaDB no está corriendo, o el host/puerto están mal. | Arranca MariaDB. Revisa `DB.HOST` / `DB.PORT` o `TENSHI_DB_HOST` / `TENSHI_DB_PORT` (el archivo de desarrollo usa el puerto `3306`). |
| `Access denied for the user "<user>"` | Usuario o contraseña incorrectos. | Revisa `DB.USER` y `TENSHI_DB_PASSWORD`. |
| `The database "<name>" does not exist` | Primera ejecución. | `npm run setup` (el usuario necesita el privilegio `CREATE`), o créala: `CREATE DATABASE tenshi CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;` |
| `The user "<user>" cannot open the database "<name>"` / `cannot create the database` | El usuario no tiene permisos sobre ella. | Pídele a un administrador: `GRANT ALL PRIVILEGES ON tenshi.* TO 'tenshi'@'%';` |
| `The database "<name>" has N pending migration(s)` | Código nuevo con tablas nuevas. | `npm run migration:run` (`npm run setup` la primera vez), o define `DB.MIGRATIONS_RUN=true`. |
| `MODULES.vector is true but MariaDB <version> has no VECTOR type` | Los vectores necesitan MariaDB 11.7+. | Actualiza el servidor o pon `MODULES.vector` en `false`. |
| `Configuration file not found: <path>` | `TENSHI_CONFIG` incorrecto, un `TENSHI_ENV` sin su `tenshi-config.<entorno>.json`, o `NODE_ENV=production` sin `tenshi-config.prod.json`. | Crea el archivo o corrige la ruta o el nombre. |
| `Refusing to start in production with an unsafe configuration: ...` | La [guarda de arranque](CONFIGURATION.md#protección-de-arranque-en-producción) encontró un problema. | Cada línea nombra una clave: define su valor real con su variable de entorno (o en el archivo del entorno). `npm run tenshi config check -- --env=prod` las lista todas juntas. |
| `Environment variable X must be a number` / `must be valid JSON` | Un valor `TENSHI_*` tiene el tipo equivocado. | Corrige la variable. |
| `Run the pending migrations first (...)` (`migration:generate`) | La migración nueva es la diferencia **después** de las pendientes. | `npm run migration:run` y luego genera otra vez. |
| `The database already matches the entities: nothing to generate.` | La entidad no está registrada, o la tabla ya existe. | Agrega la entidad a las `entities` de su módulo. |
| `Give the migration a name that starts with a letter` | `npm run migration:generate` sin un nombre. | `npm run migration:generate -- AddTasks` (fíjate en el `--`). |
| `Another process is running the migrations` | Dos procesos migrando a la vez. | Espera y ejecuta otra vez (un lock te protege). |
| `EMAIL.PROVIDER is "smtp" but EMAIL.HOST is empty` (aviso) | No hay proveedor de correo configurado. | No se envía nada (el transporte de log toma su lugar). Configura el [correo](modules/notifications-and-email.md) cuando lo necesites. |
| `400 Missed Required Header` en cada petición | Falta `x-api-key`. | Envíalo: es `TENSHI_SECRET_API_KEY`, en `.env`. |
| `401 You are not signed in` | Falta `Authorization` en una ruta privada. | Inicia sesión y envía el token de acceso. |
| `403` con un token válido | El rol no tiene el permiso del módulo (`GET /me/permissions`), o la fila pertenece a otro usuario. | Dale el permiso al rol con `/roles` (mira [usuarios y roles](modules/roles-and-permissions.md)). |
| `404 "AI is turned off"` (o OAuth, pagos, webhooks) | El «feature flag» (interruptor de función) está apagado. | Pon `MODULES.ai` (`MODULES.oauth`, `MODULES.payments`, `MODULES.webhooks`) en `true`: se aplica en vivo. |

## 11. Ahora la web

Las pantallas son otro proyecto, [Tenshi Frontend](https://github.com/fabian7593/Tenshi-Frontend). Ponlo junto a la carpeta del backend, con la
API corriendo:

```bash
cd ..
git clone https://github.com/fabian7593/Tenshi-Frontend.git web
cd web
npm ci
npx tsx scripts/tf.ts init --backend-env=../my-app/.env    # hace unas preguntas; toma la API key del archivo del backend
npm run dev                                        # http://localhost:3001/sign-in
```

Entra con el correo y la contraseña del super administrador. Desde ahí: [Primeros pasos con la web](https://github.com/fabian7593/Tenshi-Frontend/blob/main/docs/es/getting-started.md)
y [cómo crea las pantallas de tus tablas](https://github.com/fabian7593/Tenshi-Frontend/blob/main/docs/es/generator.md).

¿Ya tienes tu propia web o una aplicación móvil? Entonces no necesitas este paso: la API está completa, y `client/tenshi-client.ts` es
su cliente con tipos.

---
**Anterior:** [Índice de la documentación](README.md) · **Siguiente:** [Arquitectura](ARCHITECTURE.md) · **Índice:** [Índice de la documentación](README.md)
