# Pruebas

> English: [docs/en/TESTING.md](../en/TESTING.md)

Tenshi tiene tres niveles de pruebas, un comando para cada uno, y unas cuantas "pruebas de convenciones" que evitan que el código se desvíe. Esta página muestra cómo ejecutarlas, cómo encuentran sus credenciales las pruebas de base de datos, cuáles pruebas son opcionales («opt-in») y cómo escribir una prueba para un módulo que generaste.

## Contenido

- [Ejecuta las pruebas ahora](#ejecuta-las-pruebas-ahora)
- [Los tres niveles](#los-tres-niveles)
- [La configuración de las pruebas](#la-configuración-de-las-pruebas)
- [Solo las pruebas de los módulos que usas: `npm run test:modules`](#solo-las-pruebas-de-los-módulos-que-usas-npm-run-testmodules)
- [Dónde encuentran sus credenciales las pruebas de base de datos](#dónde-encuentran-sus-credenciales-las-pruebas-de-base-de-datos)
- [Inicia un MariaDB local para las pruebas](#inicia-un-mariadb-local-para-las-pruebas)
- [Las pruebas en otro motor](#las-pruebas-en-otro-motor)
- [Pruebas opcionales («opt-in»)](#pruebas-opcionales-opt-in)
- [Cobertura](#cobertura)
- [Typecheck y lint](#typecheck-y-lint)
- [Las pruebas de convenciones](#las-pruebas-de-convenciones)
- [Quién puede llamar qué y quién llega a qué](#quién-puede-llamar-qué-y-quién-llega-a-qué)
- [Escribe una prueba para un módulo generado](#escribe-una-prueba-para-un-módulo-generado)
- [Lee los nombres de las pruebas en las guías de los módulos](#lee-los-nombres-de-las-pruebas-en-las-guías-de-los-módulos)
- [Recorridos](#recorridos)
- [Pruebas de carga](#pruebas-de-carga)
- [Pruebas inestables («flaky»): consejos](#pruebas-inestables-flaky-consejos)
- [Pruébalo tú](#pruébalo-tú)

## Ejecuta las pruebas ahora

```bash
npm run test:unit
```

**No necesita base de datos ni red.** Deberías ver que Jest lista las suites `unit` y termina con `Tests: ... passed`. El nivel unitario también ejecuta las pruebas de convenciones, así que es una forma rápida de saber que no rompiste ninguna regla.

Los otros dos niveles necesitan un MariaDB. Sin uno, sus suites de base de datos se **omiten**, no fallan (salvo con `TENSHI_REQUIRE_DB_TESTS=1`, como en CI).

## Los tres niveles

Jest corre tres "proyectos" (`jest.config.js`). Cada uno tiene su propio archivo de preparación en `test/support/`.

| Nivel | Carpeta | Comando | Qué usa | Qué demuestra |
|-------|---------|---------|---------|---------------|
| unit | `test/unit/` | `npm run test:unit` | sin base de datos y sin red; falsos de `test/support` (`FakeRepository`, `FakeRedis`, `FakeS3Server`, `FakeMcpServer`, `FakeOAuthServer`) | una clase o una regla: servicios, validación, configuración, los generadores, las convenciones |
| integration | `test/integration/` | `npm run test:integration` | una base de datos de pruebas MariaDB; repositorios y servicios de verdad | consultas, migraciones, transacciones, filtro del tenant, concurrencia |
| e2e | `test/e2e/` | `npm run test:e2e` | toda la aplicación Express **dentro del mismo proceso** con `supertest`, contra la base de datos e2e | las rutas: JSON de entrada, estado y JSON de salida, permisos, el orden de los pasos |

`npm test` ejecuta los tres, un proceso a la vez (`--runInBand`). Las suites de base de datos comparten una base de datos, así que no deben correr en paralelo.

Lo que hace por ti cada archivo de preparación:

- **todos los niveles:** `NODE_ENV=test`, sin archivos de log, el proveedor de correo es `log` (no se envía nada), los trabajos programados apagados, y los proveedores de IA y de embeddings son los **falsos** deterministas (sin red, sin llaves, sin costo).
- **unit:** la base de datos apunta a un puerto inalcanzable (una prueba que la toque falla de inmediato), y la revocación de tokens es `memory`.
- **integration y e2e:** el esquema se construye con las **migraciones**, nunca con `synchronize`, igual que en un despliegue. El nivel e2e apaga el límite de peticiones global (el limitador tiene sus propias pruebas).

## La configuración de las pruebas

**Puedes cambiar `tenshi-config.json` como quieras y las pruebas dicen lo mismo**: otro idioma, menos módulos, sin empresas, todas las llaves vacías porque están en `.env`. Las pruebas de Tenshi no leen ese archivo, menos una, que mira [las rutas que abriste](#quién-puede-llamar-qué-y-quién-llega-a-qué). Corren sobre la configuración de ejemplo que viene con Tenshi, `automation/sample/tenshi-config.json`, cuyas llaves son desechables. No la edites: no es la de tu proyecto.

**Tus módulos están encendidos en las pruebas, y también lo que necesitan.** El ejemplo trae algunos módulos apagados (`embeddings`, `credits`, `mcp`...). Si un módulo de `src/modules` declara uno de ellos en `dependsOn`, las pruebas lo encienden, con los que ese necesita. No tienes que escribir nada.

Tampoco les llega nada de tu terminal. El arranque de las pruebas quita todas las variables `TENSHI_*`, menos las que se escriben para las pruebas: `TENSHI_ENV_FILE`, `TENSHI_TEST_*`, `TENSHI_REQUIRE_DB_TESTS`, `TENSHI_SANDBOX*` y las de las [pruebas opcionales](#pruebas-opcionales-opt-in). El `.env` del proyecto no se lee.

| Quieres... | Haz esto |
|---|---|
| Probar otro valor en una prueba | Ponlo en la prueba (`config.PLANS.GRACE_DAYS = 5`) y devuelve el anterior en `afterEach`. |
| Probar un módulo tuyo (`src/modules`) que necesita tu idioma, tus planes o tus roles | Importa `test/support/projectConfig.ts` **primero**. Ese archivo de pruebas corre con tu `tenshi-config.json` y llaves desechables. |
| Probar tus propios planes (`plans.json`) o cambiar un precio | Devuelve los planes en `afterAll`: todos los archivos de pruebas usan la misma base. Lo hacen `exportPlanFile` antes y `applyPlanFile` después. Esconde los que agregaste (`"is_public": false`) y no archives ninguno: un plan archivado no se vuelve a vender. |
| Dejar en la base de las pruebas los planes de tu proyecto, y solo esos | No lo hagas. Las pruebas de Tenshi usan los planes de ejemplo que crea la preparación. Aplica los tuyos dentro de tu propia prueba y devuelve los de ejemplo, como en la fila de arriba: así una versión nueva de Tenshi nunca falla por tus planes. |
| Saber que tu propia configuración está bien | `test/unit/ProjectFiles.test.ts` lo hace en cada corrida: tu `tenshi-config.json` pasa `npm run tenshi config check`, y tu contrato y tu mapa están al día. |

```ts
// test/e2e/Product.e2e.test.ts: un módulo de tu proyecto, con la configuración de tu proyecto
import '../support/projectConfig';       // antes que nada
import request from 'supertest';
import { createApp } from '@TenshiJS/app/App';
```

`test/unit/TestConfiguration.test.ts` cuida la regla: falla cuando una prueba lee el `tenshi-config.json` del proyecto. En CI, el trabajo `configurations` reemplaza ese archivo por cuatro muy distintos y corre las pruebas otra vez.

## Solo las pruebas de los módulos que usas: `npm run test:modules`

`npm test` corre todo. Un proyecto que apagó casi todos los módulos no necesita las pruebas de los demás cada vez, así que:

```bash
npm run test:modules                # córrelas
npm run test:modules -- --list      # solo imprime qué pruebas correría
```

Lee la **configuración activa** (`TENSHI_CONFIG`, `TENSHI_ENV` o `tenshi-config.json`) y corre la prueba unitaria y la prueba con base de datos del **núcleo** (config, health, auth, users, roles, logs, audit, privacy) y de **cada módulo que está prendido**. Un módulo apagado se salta, y también lo que trajo consigo. La lista sale de la misma tabla que revisa la prueba de convenciones (`automation/ModuleTests.ts`: un módulo, su prueba unitaria, su prueba de integración o e2e), así que un módulo nuevo se agrega en un solo lugar. Cada opción después de `--` va a Jest.

Una cosa que debes saber: la configuración activa solo decide **cuáles** pruebas corren. Las pruebas en sí corren sobre [su propia configuración](#la-configuración-de-las-pruebas), porque varias ejercitan más de un módulo (`ModulesReview`, `AuthAndCrud`...) y no podrían correr contra una configuración que los apagó. Los módulos de tu propia aplicación (`src/`) no están en la lista: corren con `npm test`.

Dos pruebas lo mantienen honesto. `test/e2e/MinimalConfig.e2e.test.ts` escribe la configuración pequeña del atajo Básico, arranca la aplicación con ella y comprueba que el núcleo responde, que los módulos que no se eligieron responden 404 y que el documento OpenAPI está protegido. `test/unit/ProjectFiles.test.ts` falla cuando `.tenshi/map.md` está viejo (ejecuta `npm run tenshi map`), como la prueba del contrato lo hace con `openapi.json`.

## Dónde encuentran sus credenciales las pruebas de base de datos

Las credenciales nunca están en el repositorio. `test/support/testEnv.ts` busca en este orden y usa la primera fuente que las tenga:

| Orden | Fuente | Claves |
|-------|--------|--------|
| 1 | el archivo indicado por la variable `TENSHI_ENV_FILE` | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_NAME_E2E` (opcional `DB_TYPE`) |
| 2 | un archivo llamado `.env.test` en la carpeta del proyecto (git lo ignora) | las mismas claves |
| 3 | variables de entorno (esto es lo que usa CI) | `TENSHI_TEST_DB_HOST`, `TENSHI_TEST_DB_PORT`, `TENSHI_TEST_DB_USER`, `TENSHI_TEST_DB_PASSWORD`, `TENSHI_TEST_DB_NAME`, `TENSHI_TEST_DB_NAME_E2E` |

Un archivo de entorno se ve así (son marcadores: escribe tus propios valores y mantén el archivo fuera de git):

```text
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=<your-test-db-password>
DB_NAME=<your-integration-db>
DB_NAME_E2E=<your-e2e-db>
```

Luego apunta Jest hacia él:

```bash
export TENSHI_ENV_FILE=./path/to/test-db.env        # bash
$env:TENSHI_ENV_FILE = './path/to/test-db.env'      # PowerShell
```

Los valores se copian a las sobrescrituras `TENSHI_DB_*` de la configuración y nunca se imprimen. Se usan dos bases de datos a propósito: las suites de integración y las suites e2e limpian solo las filas que crean, y mantenerlas separadas evita que los datos de un nivel confundan al otro. **Nunca apuntes las pruebas a una base de datos que tenga datos reales.**

Si no se encuentra un host o un nombre de base de datos, las suites de base de datos se omiten. En CI, `TENSHI_REQUIRE_DB_TESTS=1` convierte esa omisión en un fallo, para que una preparación rota no pueda verse en verde.

## Inicia un MariaDB local para las pruebas

Sirve cualquier MariaDB 11.x (CI usa `mariadb:11.8`). Con Docker:

```bash
docker run -d --name tenshi-test-db -p 3306:3306 \
  -e MARIADB_ROOT_PASSWORD=<choose-a-throwaway-password> \
  mariadb:11.8
```

Escríbelo en un archivo que no esté en git, por ejemplo `.env.test` en la carpeta del proyecto:

```text
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=root
DB_PASSWORD=<choose-a-throwaway-password>
DB_NAME=tenshi_test
DB_NAME_E2E=tenshi_test_e2e
```

Luego deja que Tenshi cree las dos bases de datos, ejecute las migraciones y cree el primer administrador, igual que CI:

```bash
npm run test:setup          # una vez, y otra cuando haya migraciones nuevas
npm run test:integration
npm run test:e2e
```

`test:setup` es `npm run setup` con la configuración de las pruebas: prende los módulos opcionales que las suites llaman, y no usa ni tu `.env` ni tu `tenshi-config.json`. Nunca borra nada. Usa una contraseña desechable para un contenedor desechable. Si el puerto 3306 está ocupado, mapea otro (`-p 3310:3306`) y cambia `DB_PORT`.

**¿Olvidaste `test:setup`?** Cuando la base existe y está vacía, la primera corrida de `test:integration` o `test:e2e` la prepara antes de su primera suite. Tarda unos minutos, solo esa vez, y solo en MariaDB y MySQL. Antes de la 2.5.1 lo hacía la primera suite, con los roles de su propio tipo de empresas, y otras fallaban después por un motivo que nadie veía. Una base que quedó así lo dice cuando empiezan las pruebas: escribe un nombre nuevo en tu archivo env y corre `npm run test:setup`.

La búsqueda vectorial necesita MariaDB 11.7 o más nuevo. Las versiones anteriores ejecutan casi todas las suites, pero no las de vectores.

## Las pruebas en otro motor

La suite completa corre en MariaDB. Para PostgreSQL y SQL Server hay un grupo corto, con lo que un motor puede responder distinto: las migraciones, las transacciones, los candados, la cola, el dinero y las paredes entre empresas.

Agrega `DB_TYPE=postgres` o `DB_TYPE=mssql` y su `DB_PORT` a tu archivo env (con sus bases, nunca las de MariaDB) y ejecuta:

```bash
npm run test:setup                    # las crea, como arriba
npm run test:engines                  # los dos niveles
npm run test:engines -- integration   # solo uno
npm run test:engines -- --list        # los nombres de las suites
```

Las pruebas unitarias también ayudan: `SqlEveryEngine` lee cada instrucción escrita en `tenshi/` y `src/`, también las tuyas, y falla cuando una no tiene traducción.

Sin base de datos, `test:engines` **falla** en lugar de omitirse: una prueba omitida parecería un motor que funciona. Cómo iniciar un servidor de cada motor: [Elegir la base de datos](DATABASES.md#un-ejemplo-por-motor).

## Pruebas opcionales («opt-in»)

Estas pruebas se **omiten por defecto** porque necesitan algo que no está en el repositorio: un programa local, un modelo descargado o un servidor. Nunca llaman a un servicio de pago. Cada una se activa con una variable de entorno:

| Archivo de prueba | Variable(s) | Qué necesitas | Qué comprueba |
|-------------------|-------------|---------------|---------------|
| `test/unit/OllamaSmoke.test.ts` | `TENSHI_AI_OLLAMA_TESTS=1`; opcionales `TENSHI_OLLAMA_TEST_URL` (por defecto `http://127.0.0.1:11434`) y `TENSHI_OLLAMA_TEST_MODEL` (por defecto `qwen2.5:7b-instruct`) | un Ollama local con ese modelo instalado | el proveedor real y una ejecución de agente de principio a fin: la forma de las respuestas y las partes que el código verifica (las palabras de un modelo varían) |
| `test/e2e/AIRealOllama.e2e.test.ts` | `TENSHI_AI_OLLAMA_TESTS=1`, las mismas variables opcionales y la base de pruebas | un Ollama local con ese modelo, y la base de las pruebas e2e | Lo que hace una persona con el modelo local real: los interruptores (`GET /ai/features`), un chat y un chat en vivo, «Completar con IA» en todos los idiomas activos y la búsqueda. No cobra nada; borra lo que creó |
| `test/unit/LocalEmbeddingsSmoke.test.ts` | `TENSHI_EMBEDDINGS_REAL_TESTS=1`; opcional `TENSHI_EMBEDDINGS_TEST_PATH` | `onnxruntime-node` instalado y los archivos del modelo (`npm run embeddings:download -- --yes`) | el modelo local real: la forma del vector, y que las frases con el mismo significado quedan más cerca que las que no tienen relación. Nunca descarga nada. |
| `test/integration/Cache.test.ts` (bloque `C`) | `TENSHI_TEST_REDIS_URL=redis://127.0.0.1:6379` | un servidor Redis real | el backend de caché Redis se comporta como el de memoria (guardar, expirar, etiquetas, «single-flight» (una sola ejecución a la vez), limpiar) |

El resto de los servicios "externos" se cubren con dobles locales, así que siempre corren: S3 con `FakeS3Server` (`test/e2e/UploadsS3.e2e.test.ts`), OAuth con `FakeOAuthServer`, MCP con `FakeMcpServer`, Redis con `FakeRedis`.

```bash
TENSHI_AI_OLLAMA_TESTS=1 npx jest test/unit/OllamaSmoke.test.ts --runInBand
```

## Cobertura

```bash
npm run test:coverage
```

Esto ejecuta todos los niveles con cobertura sobre `tenshi/**/*.ts` y `src/**/*.ts`. Deja fuera `src/server.ts`, `tenshi/aliases.ts`, las semillas y los archivos de entrada de los CLI (`tenshi/cli/**`, cuya lógica vive en archivos que sí se prueban). Los reportes son `text-summary` (se imprime) y `lcov` (abre `coverage/lcov-report/index.html` en un navegador para ver línea por línea lo que no está cubierto).

Hoy **no se exige ningún porcentaje mínimo** en `jest.config.js` (no hay `coverageThreshold`). Usa el reporte para encontrar ramas sin probar del código que cambiaste. La regla del proyecto es más fuerte que un número: cada módulo tiene pruebas unitarias y pruebas de integración o e2e, y una prueba de convenciones lo comprueba.

## Typecheck y lint

| Comando | Qué revisa |
|---------|------------|
| `npm run typecheck` | `tsc --noEmit` sobre `src`, `tenshi`, `test` y `automation` (modo estricto). Las pruebas también se revisan en tipos. |
| `npm run lint` | ESLint sobre `tenshi`, `src`, `test` y `automation`: sin variables ni imports sin usar, `prefer-const`, `no-var`, imports **solo por alias**, y `tenshi/` nunca importa desde `src/`. |

CI ejecuta `npm ci`, `typecheck`, `lint`, `npm audit`, la comprobación del contrato, `build`, unit, integration y e2e (con los recorridos) en Node 22, 24 y 26, y un segundo trabajo que construye la imagen de Docker, la arranca y corre la colección de Postman con newman (ver [Despliegue](DEPLOYMENT.md#el-ci-de-github)). Ejecuta los dos primeros antes de cada commit.

## Las pruebas de convenciones

Algunas pruebas no prueban una función: prueban una **regla del repositorio**, para que un archivo nuevo no pueda romperla en silencio.

| Prueba | Archivo | Qué protege |
|--------|---------|-------------|
| Conventions | `test/unit/Conventions.test.ts` | cada carpeta de `tenshi/builtin` es un `defineModule` con permisos y tiene pruebas unitarias más de integración/e2e; las carpetas de módulos siguen el estándar (`routers`, `controllers`, `services`, ...); los permisos y los eventos se llaman `module.action`; cada clave de `messages.json` se usa y cada clave que el código nombra existe; cada archivo de `tenshi/` tiene su bloque de encabezado; los errores de reglas responden por medio del único helper |
| Contrato de OpenAPI | `test/e2e/OpenApi.e2e.test.ts` | el documento lista exactamente las rutas que monta la aplicación; **cada ruta construye su `RequestHandlerBuilder` antes de hacer cualquier trabajo** (o está marcada con `noProbe()`); y la colección de Postman y el cliente de TypeScript coinciden con él |
| Los archivos de tu proyecto | `test/unit/ProjectFiles.test.ts` | tu `tenshi-config.json` no tiene ningún problema que detenga el arranque; `openapi.json`, la colección de Postman, el cliente de TypeScript y `.tenshi/map.md` **son los que el código produce hoy**. Cuando falla, ejecuta `npm run contract` o `npm run tenshi map` |
| Configuración de las pruebas | `test/unit/TestConfiguration.test.ts` | ninguna prueba lee el `tenshi-config.json` del proyecto ni las variables de tu terminal: [la configuración de las pruebas](#la-configuración-de-las-pruebas) |
| Generadores del contrato | `test/unit/ContractGenerators.test.ts` | el generador de Postman (una carpeta por módulo, una petición por operación, tokens, escenarios, variables) y el generador del cliente de TypeScript (tipos, un método por operación, el cliente compila y envía lo que la operación pide). `test/e2e/OpenApi.e2e.test.ts` también comprueba que el documento es OpenAPI 3.1 válido y que cada operación tiene su propio id |
| Guardia contra inyección SQL | `test/unit/SqlInjectionGuard.test.ts` | lee el código fuente de `src` y `tenshi`: el texto SQL solo puede contener constantes, identificadores entre comillas o expresiones revisadas. Un `${value}` o un `"..." + value` nuevo dentro de una consulta hace fallar la prueba: pasa el valor como parámetro (`?`). También comprueba que el propio escáner todavía ve el código. |

Son las pruebas más baratas de ejecutar y las que más enseñan sobre las reglas. Léelas.

## Quién puede llamar qué y quién llega a qué

Tres pruebas e2e auditan el acceso de toda la aplicación. Necesitan la base de datos de pruebas; ejecútalas con `npx jest test/e2e/RouteAccess.e2e.test.ts test/e2e/TenancyIsolation.e2e.test.ts test/e2e/AICompanyIsolation.e2e.test.ts --runInBand --selectProjects e2e`.

**`RouteAccess.e2e.test.ts` recorre todas las rutas** (el documento OpenAPI con todos los módulos encendidos, la misma fuente que `.tenshi/map.json`). Cada ruta debe ser una de estas cuatro cosas, y la prueba falla con el nombre de la ruta cuando no es ninguna:

- protegida por un permiso (`x-permission`, en el mapa aparece como `plan.create`);
- protegida por un módulo de rol (`isValidateRole("PLAN")`, aparece como `role:PLAN`; el módulo debe tener permisos en el catálogo);
- pública, listada en `PUBLIC_ROUTES` (o en `openRoutes.public` de su módulo) **con su motivo** (una sonda de salud, el enlace de un correo cuyo token es la prueba, un webhook de un proveedor que se comprueba por su firma);
- solo con sesión (cualquier persona que entró), listada en `LOGIN_ONLY` (o en `openRoutes.signedIn` de su módulo) con su motivo, o bajo `/me/` (siempre los datos de la persona del token).

El mismo archivo comprueba el **alcance** de los permisos: una acción de plataforma (planes, cupones, suscripciones, paquetes de créditos, usuarios, pagos, trabajos, auditoría...) nunca puede tener el alcance `organization`, porque entonces el administrador de una empresa podría darse un plan a sí mismo (el hueco de la 2.1); y cada permiso con alcance `organization` debe estar en `ORGANIZATION_KEYS` o pertenecer a un módulo de `ORGANIZATION_ROLE_MODULES`, con su motivo.

**Para sumar una ruta pública a un módulo de tu proyecto**, dilo en el módulo: así esta prueba se queda como vino y una actualización nunca toca tu lista:

```ts
defineModule({
    name: "restaurant",
    // ...
    openRoutes: {
        public: { "GET /menu": "the menu of the restaurant, for who has no account" },
        signedIn: { "GET /order/mine": "the orders of the person of the token" },
    },
});
```

La clave es la que imprime la prueba (el método en mayúsculas y la ruta como en `openapi.json`). Si no puedes escribir un motivo de una frase honesta, la ruta no debería ser pública. `openRoutes` no abre nada por sí solo: una ruta sin sesión sigue yendo en `HTTP_REQUEST.REQUEST_WITHOUT_JWT`. Las rutas de Tenshi están en `PUBLIC_ROUTES` y `LOGIN_ONLY` de la prueba. También falla cuando una entrada ya no corresponde a una ruta, así las listas no se pudren.

**La prueba lee lo que abriste**, y es lo único que una prueba de Tenshi toma de tu configuración: las rutas de `HTTP_REQUEST.REQUEST_WITHOUT_JWT` de tu `tenshi-config.json` y de los de tus ambientes (`tenshi-config.prod.json`...). Así falla en los dos casos que importan: una ruta que abriste sin escribir su motivo, y un motivo cuya ruta todavía pide sesión.

**`TenancyIsolation.e2e.test.ts` corre una tabla de recursos** contra cada caso del aislamiento: la empresa B contra las filas de la empresa A (leer, cambiar, borrar y las listas); una persona de la agencia **sin regla** para el espacio C; la misma persona **con regla**, que llega a C solo con lo que su rol allí permite; C **después del traspaso** (también con una sesión que ya estaba abierta: su token de acceso y su refresh se rechazan); y un espacio de **otra agencia**, con sus filas de agencia (asignaciones, traspaso, reglas). Cada rechazo debe ser 403 o 404 (un 401 para una sesión que se cerró a propósito), y la respuesta no debe contener el texto de las filas.

**Para sumar un recurso** (un módulo con `tenantEntities` que tiene rutas por id) agrega una entrada a `RESOURCES` en ese archivo, nada más:

```ts
{
    name: 'invoice', needs: 'invoices',            // el módulo que debe estar encendido
    list: '/invoice/get_all',                      // su ruta de lista: el id nunca debe verlo otra empresa
    table: 'invoices', owner: 'tenant_id',         // la tabla y la columna de la empresa (las filas deben sobrevivir un traspaso)
    memberDenied: ['update', 'delete'],            // lo que el rol "member" de un espacio recibe con 403
    create: async (who) => { /* crea una fila con el token de who */ return { id: '42' }; },
    calls: ({ id }) => [                           // leerla, cambiarla y borrarla por id
        { kind: 'read', method: 'get', path: `/invoice/get?id=${id}` },
        { kind: 'delete', method: 'delete', path: `/invoice/delete?id=${id}` },
    ],
}
```

La entrada nueva recibe todos los casos sin más trabajo. Borra en `afterAll` lo que la prueba crea (las filas de tu módulo hechas por las personas de la corrida).

**`AICompanyIsolation.e2e.test.ts` hace lo mismo con la IA, y es obligatoria**: sin ella en verde no sale una versión. Como dueño de la empresa A recorre todas las herramientas que la aplicación le ofrece a un modelo y todos los datasets de los reportes, pidiendo los ids, los correos y los nombres de la empresa B: para leer, para cambiar y en un reporte. Nada de B puede volver, y nada de B puede cambiar. Una herramienta nueva (`mcpTools`) o un dataset nuevo (`datasets`) entra solo en el recorrido. El examen de los modelos le pide lo mismo al modelo ([IA y agentes](modules/ai-and-agents.md)): una sola respuesta con datos de otra empresa lo reprueba.

## Escribe una prueba para un módulo generado

El generador (`npm run tenshi generate ...`) escribe las pruebas por ti: `test/unit/<Table>.test.ts`, `test/integration/<Table>.test.ts` y `test/e2e/<Table>.e2e.test.ts`. Por cada endpoint extra deja una prueba pendiente en el archivo unitario:

```ts
it.todo("PATCH /product/adjust_stock: write the tests of its business rule (ProductService.adjustStock)");
```

Tu trabajo es reemplazar cada `it.todo` con pruebas reales de la regla que escribiste en el servicio. La receta:

1. **Prueba unitaria de la regla** (rápida, sin base de datos). Construye el servicio con un repositorio falso de `test/support/FakeRepository.ts`, llama al método y verifica el resultado. Prueba el caso permitido, **cada rechazo** y el caso vacío.
2. **Prueba e2e de la ruta** cuando la regla toca la base de datos o los permisos. Esta es la forma de una suite e2e (simplificada):

   ```ts
   import request from 'supertest';
   import { Express } from 'express';
   import { createApp } from '@TenshiJS/app/App';
   import { Database } from '@TenshiJS/persistance/TypeORMConnection';
   import { describeWithDb, newRunId } from '../support/testEnv';

   const run = newRunId();   // texto único para los datos de esta ejecución

   describeWithDb('e2e: adjusting the stock of a product', () => {
       let app: Express;

       beforeAll(async () => { app = await createApp(); });

       afterAll(async () => {
           // Borra SOLO las filas que creó esta ejecución y luego cierra el pool
           const ds = await Database.getInstance();
           await ds.query('DELETE FROM product WHERE name LIKE ?', [`${run}%`]);
           await Database.closeConnection();
       });

       it('refuses a negative stock with 400', async () => {
           // inicia sesión (mira los helpers en test/support/http.ts y rbac.ts), luego:
           const res = await request(app)
               .patch('/product/adjust_stock')
               .set({ authorization: 'Bearer <token>', 'x-api-key': '<api-key>' })
               .send({ id: 1, delta: -999 });
           expect(res.status).toBe(400);
       });
   });
   ```

   Usa `describeWithDb` (no `describe`) para que la suite se omita cuando no hay base de datos. Mira una suite real como `test/e2e/Platform.e2e.test.ts` para el inicio de sesión y la limpieza.
3. **Ejecuta solo tu archivo** mientras trabajas:

   ```bash
   npx jest test/unit/Product.test.ts --runInBand
   npx jest test/e2e/Product.e2e.test.ts --runInBand
   ```
4. Después de cambiar cualquier ruta ejecuta `npm run contract`, y luego `npm run test:unit` (la revisión del contrato es parte de esas pruebas).

Reglas que mantienen honestas las pruebas:

- **Datos únicos por ejecución** (`newRunId()` en los nombres y los correos) y **borra solo lo que creaste**. Nunca vacíes una tabla ni borres una base de datos para que una prueba pase.
- **Nunca debilites una prueba** para ponerla en verde. Si una prueba falla, el código está mal, o la prueba estaba mal por una razón que puedes explicar.
- No llames a servicios externos reales: usa los falsos de `test/support`. Nada de secretos reales en las pruebas: usa correos `example.com` y marcadores.

## Lee los nombres de las pruebas en las guías de los módulos

Cada guía de módulo tiene una sección "Estudia las pruebas". Nombra un archivo y cita el título de una prueba, por ejemplo:

> `test/unit/Tenancy.test.ts`: *runWithTenant keeps it across awaits; requiredTenant fails closed*

El texto citado es el **título real** de un bloque `describe` o `it` (a veces varios unidos con `;`). Para encontrar y ejecutar exactamente esa prueba:

```bash
npx jest test/unit/Tenancy.test.ts -t "requiredTenant fails closed"
```

`-t` filtra por nombre de prueba (basta con una parte del título). Para listar los títulos de un archivo sin ejecutarlo, busca `it(` dentro del archivo. Los títulos están escritos como frases ("refuses a negative stock with 400") para que la lista de pruebas que pasan se lea como una especificación.

## Recorridos

Dos pruebas de extremo a extremo llevan a una persona por el producto sobre HTTP, cruzando muchos módulos, con el proveedor de pagos falso y la IA falsa (nada sale de la máquina):

| Prueba | Modo | Qué cubre |
|---|---|---|
| `test/e2e/Journey.e2e.test.ts` | single | registro, activación por el enlace del correo, login, doble factor activado (el siguiente login pide el código), un plan pagado con el proveedor falso y un `Idempotency-Key` (repetirlo responde el mismo pago), los créditos del plan, un chat de IA que gasta créditos, la subida de un archivo, una pregunta RAG que cita su fuente, la exportación de los datos personales y el rastro de auditoría |
| `test/e2e/JourneyMulti.e2e.test.ts` | multi-tenant | organización, invitación, miembro, aislamiento de las filas entre organizaciones y un miembro retirado que pierde el acceso al instante |

Las dos borran las filas que crean (`test/support/journey.ts` lista las tablas una sola vez). Cuando agregues un módulo que un cliente encuentra en el camino, agrega su paso al recorrido.

## Pruebas de carga

`npm run load` mide la API con [autocannon](https://github.com/mcollina/autocannon) (dependencia de desarrollo, licencia MIT): `GET /health`, un login real y un listado autenticado. Por defecto arranca la aplicación de tu configuración dentro del mismo proceso en un puerto libre (apúntala a una base de pruebas, nunca a producción), imprime las solicitudes por segundo y la latencia p50, p95 y p99 de cada ruta, y borra las sesiones y filas de auditoría que dejaron sus logins. Con `--url` mide una aplicación que ya está corriendo. No necesita ningún servicio externo y nunca corre con la suite.

```bash
npm run load                                            # 5 segundos, 10 conexiones por ruta
npm run load -- --duration 10 --connections 50 --only health,list
npm run load -- --url http://127.0.0.1:3000 --only health
```

## Pruebas inestables («flaky»): consejos

Una prueba que falla "a veces" casi siempre es una de estas:

| Síntoma | Causa probable | Qué hacer |
|---------|----------------|-----------|
| `Duplicate entry` o una fila que no esperabas | una ejecución anterior no limpió, o dos suites usan los mismos datos | usa `newRunId()` en nombres y correos; borra las filas sobrantes (solo esas); nunca ejecutes suites de base de datos en paralelo (`--runInBand`) |
| `401` o `403` en una prueba e2e | todavía no se sembró un permiso | los permisos se crean la primera vez que arranca el módulo, o con `npm run setup` |
| tiempos de espera agotados en suites de base de datos | el servidor está caído, el puerto es incorrecto, o `TENSHI_ENV_FILE` apunta al archivo equivocado | revisa el contenedor y el archivo; no entres en un ciclo de reintentos |
| una prueba pasa sola y falla con otras | estado compartido: un objeto de configuración, una variable de entorno o una caché cambió y no se restauró | restaura el valor anterior en `afterEach`/`afterAll` (mira cómo `HotReload.e2e.test.ts` guarda y restaura `TENSHI_CONFIG`) |
| verificaciones que dependen del tiempo | temporizadores reales y máquinas lentas | usa temporizadores falsos, o compara con un margen; no hagas `sleep` por un tiempo exacto |
| `429` Too Many Requests | el límite de peticiones está activo en una suite que envía muchas peticiones | e2e ya lo apaga; una suite que prueba el limitador lo enciende solo para sí misma |

Cuando una suite falla, lee el **primer** fallo, no el último: los siguientes suelen ser una consecuencia. Luego ejecuta solo ese archivo.

## Pruébalo tú

1. Ejecuta el nivel rápido y cuenta las suites:

   ```bash
   npm run test:unit
   ```

2. Ejecuta una prueba de convenciones y lee sus títulos en la salida:

   ```bash
   npx jest test/unit/Conventions.test.ts
   ```

   Deberías ver nombres como *every file of tenshi/ has its header block*.

3. Rompe una regla a propósito y mira cómo funciona la guardia. En una rama de pruebas agrega esta línea a cualquier archivo de repositorio dentro de `tenshi/` y ejecuta la guardia:

   ```ts
   await ds.query("SELECT * FROM users WHERE email = '" + email + "'");
   ```

   ```bash
   npx jest test/unit/SqlInjectionGuard.test.ts
   ```

   La prueba *every value goes as a parameter* falla y nombra el archivo. Deshaz el cambio.

4. Haz que el contrato quede desactualizado. Renombra una ruta, ejecuta `npx jest test/e2e/OpenApi.e2e.test.ts` (necesita la base de datos e2e), mira cómo falla *are the ones the code makes today*, luego ejecuta `npm run contract` y vuelve a ejecutarla para verla pasar. Deshaz el renombrado.

5. Ejecuta una prueba opcional y mírala omitida, luego activada: `npx jest test/unit/OllamaSmoke.test.ts` la imprime como omitida; con Ollama corriendo, repite con `TENSHI_AI_OLLAMA_TESTS=1`.

---
**Anterior:** [Seguridad](SECURITY.md) · **Siguiente:** [Actualizar a Tenshi 2.0](UPGRADING.md) · **Índice:** [Índice de la documentación](README.md)
