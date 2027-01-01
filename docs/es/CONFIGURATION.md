# Referencia de configuración

> English: [docs/en/CONFIGURATION.md](../en/CONFIGURATION.md)

Tenshi lee **un solo archivo JSON** y deja que las **variables de entorno** cambien cualquier valor. Esta página lista
todas las claves de `tenshi-config.json`: su tipo, el valor que se usa cuando la clave no está, si un cambio se
aplica **en vivo** (recarga en caliente) o necesita un **reinicio**, su variable de entorno y qué hace.

## Cómo leer esta página

- **Empieza con los ejemplos y luego busca la clave que necesitas.** No tienes que leer la página de arriba
  abajo. Primero lee [Qué archivo se lee](#qué-archivo-se-lee) y [Variables de entorno](#variables-de-entorno);
  después usa el contenido como si fuera un diccionario.
- **Por defecto** es el valor que usa el código cuando la clave no está (el «normalizador» de
  `tenshi/config/ConfigManager.ts`). **No** es el valor del archivo de desarrollo. Un guion (`—`) significa
  «no hay valor por defecto: la clave es obligatoria, o la función está apagada sin ella».
- **Aplicado** es `live` (una recarga en caliente lo cambia al instante) o `restart` (se lee una sola vez al arrancar). La lista de
  claves que piden reinicio está en [Recarga en caliente](#recarga-en-caliente). Una clave que no aparece en esa lista es `live`.
- **Variable** es la variable de entorno fija de esa clave. Un guion significa «usa la forma genérica
  `TENSHI__SECTION__KEY`» (mira [Variables de entorno](#variables-de-entorno)).
- Toda clave es **opcional, salvo que la tabla diga `obligatorio`**. Si falta una sección, recibe todos sus valores por defecto, así que un
  archivo viejo sigue funcionando.
- Los nombres en mayúsculas son claves del archivo. Los nombres en minúsculas dentro de `<paréntesis angulares>` son nombres que tú
  eliges (`FEATURE_FLAGS.<name>`).

¿Eres nuevo? Haz primero [Primeros pasos](GETTING-STARTED.md): crea por ti un `tenshi-config.json` que funciona y un `.env`.
Las guías de abajo explican el *porqué* de cada área; esta página es solo la referencia.

## Contenido

- [Qué archivo se lee](#qué-archivo-se-lee) · [Un archivo por entorno](#un-archivo-por-entorno) · [Un archivo de configuración pequeño](#un-archivo-de-configuración-pequeño) · [Revisar un entorno](#revisar-un-entorno)
- [Variables de entorno](#variables-de-entorno) · [El archivo `.env`](#el-archivo-env)
- [Recarga en caliente](#recarga-en-caliente)
- [Protección de arranque en producción](#protección-de-arranque-en-producción) · [Reglas de los módulos](#reglas-de-los-módulos)
- [Claves por sección](#claves-por-sección):
  [MODULES](#modules) · [COMPANY](#company) · [SERVER](#server) · [SUPER_ADMIN](#super_admin) ·
  [DB](#db) · [URL_FILES](#url_files) · [LOG](#log) · [HTTP_REQUEST](#http_request) · [JWT](#jwt) ·
  [ROLES](#roles) · [SESSIONS](#sessions) · [TENANCY](#tenancy) · [FILE_STORAGE](#file_storage) ·
  [EMAIL](#email) · [AI](#ai) · [EMBEDDINGS](#embeddings) · [MATCHER](#matcher) · [VECTOR](#vector) ·
  [JOBS](#jobs) · [OAUTH](#oauth) · [TWO_FACTOR](#two_factor) · [AUDIT](#audit) · [PRIVACY](#privacy) ·
  [QUEUE](#queue) · [WEBHOOKS](#webhooks) · [MCP](#mcp) · [FEATURE_FLAGS](#feature_flags) ·
  [PREFERENCES](#preferences) · [UDC](#udc) · [PLANS](#plans) · [CREDITS](#credits) · [CACHE](#cache) ·
  [UPLOADS](#uploads) · [OPENAPI](#openapi) · [PAYMENTS](#payments) · [REPORTS](#reports) ·
  [SCHEDULES](#schedules) · [CUSTOMER_CHAT](#customer_chat) · [LEADS](#leads) · [Claves eliminadas](#claves-eliminadas)
- [Variables de entorno del proceso](#variables-de-entorno-del-proceso)
- [Guías relacionadas](#guías-relacionadas)

## Qué archivo se lee

| Archivo | Está en git | Cuándo |
|---------|-------------|--------|
| `tenshi-config.json` | **sí** | Desarrollo y pruebas (el de por defecto). Solo tiene valores de localhost y secretos marcados como `dev-only`: cualquiera puede leerlos en GitHub. |
| `tenshi-config.<entorno>.json` | **sí**, sin secretos | `TENSHI_ENV=<entorno>` (`local`, `dev`, `staging`, `prod` o un nombre tuyo). Mira [Un archivo por entorno](#un-archivo-por-entorno). |
| `tenshi-config.prod.json` | **sí**, sin secretos | `NODE_ENV=production` cuando no hay `TENSHI_ENV`. |
| `tenshi-config.local.json` | **no** (`.gitignore`) | `TENSHI_ENV=local`: el archivo de tu propia máquina. |
| Cualquier archivo | — | `TENSHI_CONFIG=/path/to/file.json` gana a todos los de arriba. |

El archivo se busca en la carpeta de trabajo y después en la carpeta de la aplicación (`build/` para la
aplicación compilada). Las rutas relativas de `URL_FILES.REGEX_JSON` siguen la misma regla.

**¿Por qué un archivo por entorno?** El archivo que está en git permite que una persona nueva ejecute el proyecto de inmediato. Los secretos
reales nunca deben estar en git, así que por defecto los archivos de los demás entornos solo tienen lo que no es secreto y los secretos vienen
de `.env` o de variables de entorno. También puedes guardarlos en el archivo: mira [Dónde van los secretos](#dónde-van-los-secretos).

### Un archivo por entorno

`TENSHI_ENV` nombra el entorno y Tenshi lee `tenshi-config.<nombre>.json`. El orden es: la ruta explícita del código, luego
`TENSHI_CONFIG`, luego `TENSHI_ENV`, luego `NODE_ENV=production` (`tenshi-config.prod.json`) y luego `tenshi-config.json`. Sin
`TENSHI_ENV` nada cambia. El nombre es una palabra en minúsculas (`staging`, `qa-2`); cualquier otra cosa se rechaza, así la
variable nunca puede apuntar fuera del proyecto. Si el archivo no existe, el error lo nombra.

```bash
TENSHI_ENV=staging npm run dev          # lee tenshi-config.staging.json
NODE_ENV=production TENSHI_ENV=prod npm start
```

Los archivos de los entornos **se suben a git**: por defecto no tienen secretos (el instalador los deja vacíos, y [`config check`](#revisar-un-entorno)
avisa cuando alguno tiene un valor). Los secretos viven en el `.env` que está junto al archivo en uso, o en variables `TENSHI_*`
([Dónde van los secretos](#dónde-van-los-secretos) explica la otra opción).
`npm run tenshi init` pregunta qué entornos crear y los escribe: `local` y `dev` con la depuración encendida, `staging` y `prod`
con la depuración apagada y `DB.SYNCHRONIZE` apagado.

### Un archivo de configuración pequeño

El instalador escribe un `tenshi-config.json` **pequeño**: las secciones del núcleo y las de los módulos que elegiste. Todo lo demás
no está en el archivo y usa los valores por defecto de la columna **Default** de esta página. Eso incluye las secciones del núcleo:
`COMPANY`, `SERVER`, `SUPER_ADMIN`, `DB`, `JWT` (la duración de cada token; nunca un secreto), `URL_FILES`, `LOG` y las rutas
públicas de `HTTP_REQUEST` tienen valores por defecto, y son los seguros (depuración apagada, ningún secreto).

Para prender un módulo después: agrega su línea a `MODULES` (`npm run tenshi module enable <nombre>` lo hace y prende lo que necesita),
agrega su sección solo si quieres valores distintos de los de por defecto, y ejecuta `npm run setup` para que existan sus tablas. Luego
[`config check`](#revisar-un-entorno) dice qué falta: un módulo que necesita, un proveedor sin prender, una clave vacía.

### Revisar un entorno

```bash
npm run tenshi config check -- --env=staging
```

Lee el archivo como lo hace el servidor (el archivo, el `.env` junto a él, las variables `TENSHI_*`, los valores por defecto) y dice qué
detendría al servidor o qué falta. Está hecho para CI/CD: **nunca imprime un valor** (solo nombres de claves, de variables y de archivos) y
sale con un código distinto de 0 cuando algo está mal. No abre la base de datos.

| Revisa | Resultado |
|--------|-----------|
| Que el archivo exista, sea JSON y sea un objeto | problema (el error nunca cita el archivo) |
| Una sección que Tenshi no conoce, una sección de tipo equivocado, un valor de `MODULES` que no es true o false | problema |
| Una clave dentro de una sección que Tenshi no lee, una clave de 1.x que se quitó | aviso |
| Un módulo prendido que necesita otro apagado, y lo que necesita un módulo prendido (un proveedor de pago, una llave de IA, la línea que dice qué hace tu producto, la llave de los webhooks) | problema o aviso |
| La [protección de arranque](#protección-de-arranque-en-producción), con `--env=prod`, `--production` o `NODE_ENV=production` | problema |
| Un secreto vacío en el entorno, con la variable que lo llena | aviso (problema con la protección) |
| Un secreto escrito en un archivo que se sube a git | aviso |

Opciones: `--env=<nombre>` (o `TENSHI_ENV`), `--production`, `--strict` (los avisos también fallan), `--json` y `--online` (lee los planes de PayPal de los precios que tienen prueba y lista los que tienen un ciclo de prueba distinto de `trial_days`; necesita las llaves de PayPal y la base de datos). También avisa cuando Tilopay está habilitado y `PLANS.TRIAL_PAYMENT_METHOD` es `"start"`: Tilopay no tiene una llamada para comprobar un token de tarjeta, así que la prueba confía en el regreso del navegador. Desde la compilación (Docker, un
servidor) usa `npm run config:check:prod`.

### Cambiar una clave con un comando

```bash
npm run tenshi config get -- TENANCY.MODE PLANS                       # una clave, o un grupo entero
npm run tenshi config set -- TENANCY.SEATS=false PLANS.GRACE_DAYS=5 --dry-run
npm run tenshi config set -- --env=prod PREFERENCES.LANGUAGES=en,es   # tenshi-config.prod.json
```

`config set` escribe una o más claves del archivo de un entorno. Es lo que usan las [skills](SKILLS.md), y es más seguro que un editor,
porque revisa **antes** de escribir:

| Revisa | Qué pasa |
|-----------|--------------|
| Que la clave exista | Un error de tecleo (`TENANCY.SEAT`) se rechaza, y dice las claves de ese grupo |
| Que el valor sea el que leería el servidor | `PLANS.GRACE_DAYS=abc` se rechaza: el servidor leería `3` en silencio |
| Las reglas del arranque (las mismas de `config check`) | Un cambio que detendría al servidor se rechaza: dominios propios sin marca blanca, un idioma por defecto apagado, una fuente que no está |
| Que no sea un secreto | Por el nombre de la clave (`PASSWORD`, `SECRET`, `API_KEY`, `TOKEN`...) y por el valor (`sk_test_...`, una dirección con una contraseña dentro). Dice la variable de `.env` donde la escribes **tú** |

Muestra el valor antes y después, dice si hay que reiniciar el servidor, avisa cuando una variable `TENSHI_*` le gana al archivo, y guarda
una copia del archivo anterior (`tenshi-config.prod.json.bak-<hora>`). Con `--dry-run` no escribe nada. Una lista se escribe con comas
(`en,es`), y un grupo como JSON. `config get` muestra el valor que lee el servidor; un secreto nunca se muestra.

Un número o un interruptor nunca es un secreto, aunque su nombre lo parezca (`AUTH.PASSWORD_POLICY.MIN_LENGTH=12` se escribe). Un texto con
un nombre así (`AUTH.PASSWORD_POLICY.BLOCKLIST_FILE`) se edita en el archivo. **¿Cuál elijo**, un archivo por entorno o una variable? Lo que es igual para todos va en el archivo, con este comando; lo que
solo tiene un servidor, o es secreto, en su `.env`.

Una clave cuyo nombre es `//` (por ejemplo `EMBEDDINGS."//"`) es un comentario: Tenshi la ignora.

## Variables de entorno

Las variables de entorno cambian lo que dice el archivo. Sus **nombres** se escriben en el log; sus valores nunca.

| Forma | Ejemplo | Cambia |
|-------|---------|--------|
| Un nombre fijo (columna «Variable» de abajo) | `TENSHI_DB_PASSWORD` | la clave de esa fila |
| `TENSHI_AI_<NAME>_API_KEY`, `TENSHI_AI_<NAME>_BASE_URL` | `TENSHI_AI_OPENAI_API_KEY`, y `TENSHI_AI_TAVILY_API_KEY` para la búsqueda en la web | `AI.PROVIDERS.<NAME>.API_KEY` / `.BASE_URL` |
| `TENSHI_OAUTH_<NAME>_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI` | `TENSHI_OAUTH_GOOGLE_CLIENT_SECRET` | `OAUTH.PROVIDERS.<NAME>.*` |
| `TENSHI_PAYMENTS_<NAME>_<KEY>` (KEY: `SECRET_KEY`, `PUBLISHABLE_KEY`, `WEBHOOK_SECRET`, `CLIENT_ID`, `CLIENT_SECRET`, `WEBHOOK_ID`, `API_USER`, `API_PASSWORD`, `API_KEY`) | `TENSHI_PAYMENTS_STRIPE_SECRET_KEY` | `PAYMENTS.PROVIDERS.<NAME>.<KEY>` |
| `TENSHI__SECTION__KEY` (doble guion bajo = un nivel) | `TENSHI__LOG__LOG_FILE=false` | **cualquier** clave. Los números y los booleanos se convierten; las listas y los objetos van en JSON: `TENSHI__SERVER__CORS__ALLOWED_ORIGINS='["https://app.example.com"]'` |

Reglas:

- El orden es: el archivo, después los nombres fijos, después los tres patrones de proveedor, después `TENSHI__SECTION__KEY`.
  Gana el último.
- El tipo de una variable genérica `TENSHI__...` sale del valor que ya está en el archivo. Una clave que no está en
  el archivo se lee como texto. Un número que no es un número, o un JSON que no se puede leer, detiene el
  arranque con un mensaje que nombra la variable.
- Los booleanos aceptan `1`, `true`, `yes` y `on` (con mayúsculas o minúsculas); cualquier otra cosa es `false`.
- Los nombres de los módulos van en minúsculas en el archivo, pero pueden ir en mayúsculas en una variable:
  `TENSHI__MODULES__PAYMENTS=false`.

Los nombres fijos (también están en la columna «Variable» de cada sección):

| Variable | Clave |
|----------|-------|
| `TENSHI_PORT` | `SERVER.PORT` |
| `TENSHI_SECRET_API_KEY` | `SERVER.SECRET_API_KEY` |
| `TENSHI_TRUSTED_PROXY_KEY` | `SERVER.TRUSTED_CLIENT_IP.PROXY_KEY` |
| `TENSHI_DB_TYPE`, `TENSHI_DB_HOST`, `TENSHI_DB_PORT`, `TENSHI_DB_USER`, `TENSHI_DB_PASSWORD`, `TENSHI_DB_NAME` | `DB.TYPE`, `DB.HOST`, `DB.PORT`, `DB.USER`, `DB.PASSWORD`, `DB.NAME` |
| `TENSHI_JWT_MAIN_SECRET`, `TENSHI_JWT_REFRESH_SECRET`, `TENSHI_JWT_FORGOT_SECRET`, `TENSHI_JWT_REGISTER_SECRET` | las cuatro `JWT.*.SECRET_KEY` |
| `TENSHI_SUPER_ADMIN_EMAIL`, `TENSHI_SUPER_ADMIN_PASSWORD` | `SUPER_ADMIN.USER_EMAIL`, `SUPER_ADMIN.PASSWORD` |
| `TENSHI_EMAIL_AUTH_USER`, `TENSHI_EMAIL_AUTH_PASSWORD`, `TENSHI_EMAIL_FROM`, `TENSHI_EMAIL_BREVO_API_KEY`, `TENSHI_EMAIL_RESEND_API_KEY`, `TENSHI_EMAIL_RESEND_WEBHOOK_SECRET` | `EMAIL.AUTH_USER`, `EMAIL.AUTH_PASSWORD`, `EMAIL.EMAIL_FROM`, `EMAIL.BREVO_API_KEY`, `EMAIL.RESEND_API_KEY`, `EMAIL.RESEND_WEBHOOK_SECRET` |
| `TENSHI_AWS_BUCKET_NAME`, `TENSHI_AWS_ACCESS_KEY`, `TENSHI_AWS_SECRET_ACCESS_KEY` | `FILE_STORAGE.AWS.BUCKET_NAME`, `.ACCESS_KEY`, `.SECRET_ACCESS_KEY` |
| `TENSHI_TWO_FACTOR_ENCRYPTION_KEY` | `TWO_FACTOR.ENCRYPTION_KEY` |
| `TENSHI_WEBHOOKS_ENCRYPTION_KEY` | `WEBHOOKS.ENCRYPTION_KEY` |
| `TENSHI_MCP_ENCRYPTION_KEY` | `MCP.ENCRYPTION_KEY` |
| `TENSHI_REDIS_URL` | `CACHE.REDIS.URL` |
| `TENSHI_UPLOADS_SIGNING_SECRET` | `UPLOADS.SIGNING_SECRET` |

Genera un secreto con:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

### El archivo `.env`

Cuando el servidor arranca (y en las herramientas de línea de comandos que leen la configuración), Tenshi busca un archivo llamado
`.env` **en la misma carpeta que el archivo de configuración en uso** y copia sus líneas `KEY=VALUE` al
entorno, *antes* de aplicar los cambios de arriba. Es el lugar para los secretos.

- Una variable que **ya existe** en el entorno gana al archivo. Así, una variable real del servidor
  gana a `.env`, y `.env` gana a `tenshi-config.json`.
- Las líneas que empiezan con `#` son comentarios. Se aceptan `export KEY=value` y las comillas (`KEY="a value"`).
  Una línea que no es una asignación se ignora.
- Una línea **vacía** (`TENSHI_DB_PASSWORD=`) se salta, así se usa el valor escrito en el archivo de configuración.
- Nunca se sube a git (`.gitignore` tiene `.env` y `.env.*`). `npm run tenshi init` lo crea por ti con
  llaves al azar para los secretos de cifrado (mira [Primeros pasos](GETTING-STARTED.md)).
- **No se lee cuando `NODE_ENV=test`**. Las pruebas toman los datos de su base de datos de otro lugar (mira
  [Variables de entorno del proceso](#variables-de-entorno-del-proceso)).

Cualquier variable de esta página funciona en `.env`, por ejemplo:

```text
TENSHI_DB_PASSWORD=<your-db-password>
TENSHI_JWT_MAIN_SECRET=<48-random-characters>
TENSHI__SERVER__CORS__ALLOWED_ORIGINS=["https://app.example.com"]
```

### Dónde van los secretos

Hay dos formas, y las dos funcionan:

| Forma | Cómo | Cuándo usarla |
|-------|------|---------------|
| **`.env` o variables `TENSHI_*`** (recomendada) | Los secretos viven en `.env` (nunca se sube a git) o en las variables de tu servidor o de tu panel en la nube; los archivos de configuración no tienen ninguno, así que todos se pueden subir. | Casi siempre. Es lo que esperan Docker, los servidores con PM2 y las plataformas en la nube. |
| **El archivo de configuración** | Escribe el secreto en `tenshi-config.<entorno>.json` y **agrega ese archivo a `.gitignore`**. | Prefieres un solo archivo con todo. |

El orden, del más fuerte al más débil: una variable del entorno del sistema, luego `.env`, luego el archivo de configuración. Una
línea vacía en `.env` no tapa el valor del archivo. [`config check`](#revisar-un-entorno) avisa por cada secreto que encuentra en
un archivo de configuración (un aviso, no una falla) y te recuerda dejar ese archivo fuera de git.

## Recarga en caliente

Con `SERVER.CONFIG_HOT_RELOAD` (por defecto `true`) cada proceso vigila el archivo de configuración en uso
(lo revisa cada 2 segundos) y aplica un cambio **sin reiniciar**:

1. El texto nuevo debe ser un JSON válido y conservar todas las secciones del archivo en uso. Un archivo guardado a medias se rechaza.
2. Las variables de entorno se aplican de nuevo sobre el archivo nuevo. Después, `SERVER.PORT`, `DB.HOST`, `DB.NAME` y
   `JWT.MAIN_TOKEN.SECRET_KEY` deben tener un valor, en el archivo o en el entorno: un secreto que vive solo en `.env`
   no falta. Se completan los valores por defecto.
3. En producción, la [protección de arranque](#protección-de-arranque-en-producción) debe aceptarlo.
4. Las [reglas de los módulos](#reglas-de-los-módulos) deben aceptarlo (por ejemplo, no puedes apagar un módulo
   que otro módulo encendido necesita).
5. Los valores se escriben dentro de los objetos que ya están en uso, así que cada módulo los ve en su siguiente lectura.
   El evento `config.changed` vacía las cachés de las fábricas («Factory») (AI, email, archivos, carpeta de logs, OAuth,
   pagos) y, cuando cambió una clave `ROLES.*` o `SERVER.SUPER_ADMIN_ROLE`, vacía los roles que están en memoria
   (`tenshi/config/ConfigReactions.ts`).
6. El log nombra las claves que cambiaron y cuáles de ellas necesitan reinicio. Nunca escribe un valor.

Cuando algo falla, se queda la configuración que estaba en uso y el log dice por qué. En un clúster cada proceso
se recarga por su cuenta.

**Qué necesita reinicio.** Estas claves se leen una sola vez al arrancar (salen de `RESTART_KEYS` en
`tenshi/config/ConfigReload.ts`). El cambio se guarda, pero solo tiene efecto después de reiniciar:

| Clave que pide reinicio | Por qué |
|-------------------------|---------|
| `SERVER.PORT`, `SERVER.SHUTDOWN_TIMEOUT_MS`, `SERVER.CONFIG_HOT_RELOAD` | El socket, el apagado y el vigilante se configuran una sola vez. |
| todas las claves `DB.*`, salvo `DB.TRANSACTION_RETRIES` y `DB.TRANSACTION_RETRY_DELAY_MS` | El pool de conexiones se abre una sola vez. Las dos claves de reintento se leen en cada transacción. |
| `VECTOR.DIMENSIONS`, `VECTOR.DISTANCE`, `VECTOR.M` | Las tablas de vectores y su índice vienen de migraciones. |
| `JOBS.ENABLED`, `JOBS.TIMEZONE` | El planificador arranca sus trabajos («jobs») una sola vez. |
| `URL_FILES.REGEX_JSON` | Las expresiones regulares se cargan una sola vez. |
| `TENANCY.MODE` | Una organización o varias (single o multi-tenant) queda fijo mientras vive el proceso. |
| `CACHE.DRIVER`, `CACHE.PREFIX`, `CACHE.MAX_KEYS`, `CACHE.REDIS.*` | El driver de la caché se construye una sola vez. |
| `MODULES.<name>` **encendido** para un módulo que este proceso no cargó al arrancar | Sus rutas, entidades y tablas todavía no existen en este proceso. Apagar un módulo, o volver a encender uno que sí se cargó, es en vivo. |

Todo lo demás es **en vivo** (`live`). Reinicia con `npm run cluster:reload` (reemplaza los procesos uno por uno, sin
tiempo de caída) o deteniendo y arrancando el proceso. El número de procesos es `TENSHI_INSTANCES`
(mira [Variables de entorno del proceso](#variables-de-entorno-del-proceso)).

## Protección de arranque en producción

Con `NODE_ENV=production` el servidor **se niega a arrancar** (y una recarga en caliente se rechaza) cuando:

- el archivo en uso es `tenshi-config.json` (usa el archivo del entorno, `tenshi-config.prod.json` o `TENSHI_ENV=<entorno>`, o `TENSHI_CONFIG`);
- `JWT.*.SECRET_KEY`, `SERVER.SECRET_API_KEY`, `SUPER_ADMIN.PASSWORD` o `DB.PASSWORD` está vacío;
- `AUTH.PASSWORD_POLICY.BLOCKLIST_FILE` tiene una ruta pero el archivo no existe o no se puede leer, o `SUPER_ADMIN.PASSWORD` no cumple la política de contraseñas;
- algún secreto todavía tiene un valor `dev-only` o el valor del `tenshi-config.json` que está en git;
- un secreto JWT, `SERVER.SECRET_API_KEY`, `TWO_FACTOR.ENCRYPTION_KEY`, `WEBHOOKS.ENCRYPTION_KEY` o
  `MCP.ENCRYPTION_KEY` tiene menos de 32 caracteres (una llave opcional vacía sí se permite), o dos secretos JWT
  son iguales;
- `SERVER.IS_DEBUGGING` o `DB.SYNCHRONIZE` es `true`;
- `TWO_FACTOR.REQUIRED_ROLES` tiene valor pero falta `TWO_FACTOR.ENCRYPTION_KEY`, o `MODULES.webhooks` está encendido sin
  `WEBHOOKS.ENCRYPTION_KEY`;
- `SERVER.TRUSTED_CLIENT_IP` está encendido con una `PROXY_KEY` de menos de 32 caracteres, o una llave de `SERVER.SCOPED_API_KEYS`
  es corta, es un valor de desarrollo o es igual a `SERVER.SECRET_API_KEY`;
- con `MODULES.oauth`: `FRONTEND_REDIRECT_URL` no es https, o un proveedor encendido no tiene `CLIENT_ID` /
  `CLIENT_SECRET`, o una de sus direcciones no es https;
- con `MODULES.payments`: el proveedor `FAKE` está encendido, `RETURN_URL` / `CANCEL_URL` / un `API_URL` no es https,
  un proveedor encendido no tiene una clave obligatoria, o (a menos que `PAYMENTS.ALLOW_TEST_MODE` esté activo) Stripe tiene llaves de prueba o
  PayPal no está en modo `live`;
- `MODULES.ai` está encendido y un perfil usa el proveedor `fake`;
- `MODULES.embeddings` está encendido y `EMBEDDINGS.PROVIDER` es `"fake"`.

El error lista los **nombres de las claves**, nunca sus valores. Los secretos opcionales (email, S3, AI, pagos, OAuth,
llaves de cifrado y de Redis) pueden estar vacíos, pero nunca con un valor de desarrollo.

Estas cosas **no** detienen un arranque en producción, pero el arranque imprime una advertencia: llaves de prueba permitidas con
`PAYMENTS.ALLOW_TEST_MODE`, `WEBHOOKS.BLOCK_PRIVATE_NETWORKS` en `false`, `MCP.CLIENT.BLOCK_PRIVATE_NETWORKS` en
`false` (ambas abren una puerta a SSRF), un `MODULES.<name>` que no es un módulo de la aplicación (se
ignora) y un `PLANS.CATALOG` viejo que todavía está en el archivo.

### Reglas de los módulos

Estas revisiones corren en todos los entornos, al arrancar y en cada recarga en caliente. Si una falla, se detiene el arranque (o se rechaza
la recarga) con un mensaje que dice qué clave cambiar:

- un módulo encendido necesita los módulos de los que depende (`payments` necesita `billing` y `queue`; `credits` necesita
  `billing`; `embeddings` necesita `vector` y `queue`; `rag` y `webhooks` necesitan `queue`; `semantic` necesita
  `vector`; `uploads` necesita `document` y `queue`);
- `EMAIL.USE_QUEUE: true` necesita `MODULES.queue`;
- dos módulos encendidos no pueden ofrecer una herramienta MCP con el mismo nombre;
- `TENANCY.MODE` debe ser `"single"` o `"multi"`, y `"multi"` necesita `MODULES.organizations`;
- con `MODULES.uploads` y `FILE_STORAGE.PROVIDER: "s3"`, `UPLOADS.CHUNK_SIZE_MB` debe ser 5 o más;
- con `MODULES.embeddings`: `EMBEDDINGS.PROVIDER` debe ser `local`, `ai` o `fake`; `"ai"` necesita `MODULES.ai`;
  `"local"` necesita los paquetes opcionales `onnxruntime-node` y `@huggingface/tokenizers` y los archivos del modelo
  (`npm run embeddings:download`).

## Claves por sección

### MODULES

El **único** lugar que enciende o apaga un módulo. Una entrada por módulo: un nombre en minúsculas y `true` o
`false`. Un módulo que el archivo no nombra usa su valor por defecto. Mira la
[guía de módulos](core/modules-and-generator.md) para saber cómo se define un módulo.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `MODULES.<name>` | booleano | el valor por defecto de ese módulo (abajo) | live (mira [Recarga en caliente](#recarga-en-caliente) para encender uno) | `TENSHI__MODULES__<NAME>` | Enciende o apaga el módulo. Un módulo del núcleo siempre está encendido (`false` se ignora con una advertencia). |

Valores por defecto:

| Grupo | Módulos |
|-------|---------|
| **Núcleo**, siempre encendidos | `MODULES.audit`, `MODULES.auth`, `MODULES.config`, `MODULES.health`, `MODULES.logs`, `MODULES.privacy`, `MODULES.roles`, `MODULES.users` |
| **Encendidos** si no se nombran | `MODULES.billing`, `MODULES.cache`, `MODULES.document`, `MODULES.email`, `MODULES.notification`, `MODULES.openapi`, `MODULES.organizations` (solo funciona cuando `TENANCY.MODE` es `"multi"`), `MODULES.preferences`, `MODULES.queue`, `MODULES.udc`, `MODULES.uploads` |
| **Apagados** si no se nombran | `MODULES.ai`, `MODULES.credits`, `MODULES.customer_chat`, `MODULES.embeddings`, `MODULES.leads`, `MODULES.mcp`, `MODULES.oauth`, `MODULES.payments`, `MODULES.prompts`, `MODULES.rag`, `MODULES.reports`, `MODULES.schedules`, `MODULES.semantic`, `MODULES.vector`, `MODULES.webhooks` |

El archivo de desarrollo enciende `MODULES.ai`, `MODULES.rag`, `MODULES.prompts`, `MODULES.billing`,
`MODULES.payments`, `MODULES.webhooks`, `MODULES.queue`, `MODULES.uploads`, `MODULES.openapi`, `MODULES.udc`,
`MODULES.notification`, `MODULES.document`, `MODULES.reports`, `MODULES.schedules`, `MODULES.preferences` y `MODULES.email`, y deja apagados
`MODULES.credits`, `MODULES.vector`, `MODULES.embeddings`, `MODULES.semantic`, `MODULES.oauth` y `MODULES.mcp`.
Un nombre que no es un módulo de tu aplicación se ignora (el arranque avisa).

### COMPANY

Se usa en los emails y en los enlaces.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `COMPANY.NAME` | texto | — | live | — | Nombre que se muestra en los emails y como emisor del 2FA cuando `TWO_FACTOR.ISSUER` está vacío. |
| `COMPANY.LOGO` | texto (URL) | — | live | — | Logo de las plantillas de email. |
| `COMPANY.BACKEND_HOST` | texto (URL) | — | live | — | Dirección pública de esta API, con `/` al final. Los enlaces de activación y de recuperación empiezan con ella. |
| `COMPANY.FRONT_END_HOST` | texto (URL) | `"http://localhost:3001/"` | live | — | Dirección de tu front end, con `/` al final (los botones de los correos). La web de Tenshi corre en el puerto **3001** en desarrollo y el backend en el 3000. |
| `COMPANY.LOGIN_URL` | texto (URL) | — | live | — | Página de inicio de sesión del front end (emails, página de activación). |
| `COMPANY.RESET_PASSWORD_URL` | texto | — | live | — | Ruta de la página para restablecer la contraseña, que se agrega a `FRONT_END_HOST` (`password_reset/`). |
| `COMPANY.MAIN_COLOR` | texto | — | live | — | Color principal de los emails (`#0DA5FF`). |
| `COMPANY.BACKGROUND_COLOR` | texto | — | live | — | Color de fondo de los emails. |
| `COMPANY.LANDING_PAGE` | texto (URL) | — | live | — | Página de aterrizaje a la que enlazan los emails. El instalador escribe la dirección de tu web. |

### SERVER

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `SERVER.PORT` | número | `obligatorio` | restart | `TENSHI_PORT` | Puerto en el que escucha el servidor HTTP. |
| `SERVER.SECRET_API_KEY` | texto (secreto) | `obligatorio` en producción | live | `TENSHI_SECRET_API_KEY` | Valor del encabezado `x-api-key`. Mínimo 32 caracteres en producción. |
| `SERVER.VALIDATE_API_KEY` | booleano | `false` | live | — | `true` = toda ruta que no esté en `HTTP_REQUEST.REQUEST_WITHOUT_API_KEY` necesita `x-api-key`. |
| `SERVER.IS_DEBUGGING` | booleano | `false` | live | — | Más mensajes en la consola; el enlace de activación responde una página HTML; la Swagger UI y `GET /openapi.json` quedan abiertas. Debe ser `false` en producción. No apaga Helmet ni el límite de peticiones. |
| `SERVER.FAIL_LOGIN_MAX_NUMBER` | número | `3` | live | — | Contraseñas (o códigos 2FA) equivocados antes de bloquear la cuenta. |
| `SERVER.FAIL_LOGIN_LOCK_MINUTES` | número | `15` (`0` permitido) | live | — | Minutos que la cuenta queda bloqueada; luego se desbloquea sola. `0` = bloqueada hasta que la persona la recupere (`/auth/recover_user`). |
| `SERVER.DEFAULT_LANGUAGE` | texto | — | live | — | Idioma de los correos, recibos y avisos cuando la persona no tiene uno: `en`, `es`, `pt-BR`, `zh-CN` o `ja`, uno de `PREFERENCES.LANGUAGES`. Mira [Idiomas](modules/i18n.md). |
| `SERVER.FORMAT_DATE` | texto | — | live | — | Configuración regional («locale») para dar formato a las fechas (`es-ES`). |
| `SERVER.IN_MAINTENANCE` | booleano | `false` | live | — | `true` = toda petición, salvo `GET /health` y `GET /ready`, responde 503. |
| `SERVER.SUPER_ADMIN_ROLE` | texto | `null` | live | — | Código de rol del super administrador (el rol de sistema `super_admin` de la base de datos): el usuario super admin se crea con él y se salta las revisiones de dueño. Un cambio también vacía los roles que están en memoria. |
| `SERVER.TRUST_PROXY` | booleano, número, texto o lista | `false` | live | — | `trust proxy` de Express. Actívalo detrás de Nginx o de un balanceador para que la IP del cliente sea la del visitante. Déjalo en `false` cuando los clientes llegan directo a la aplicación. |
| `SERVER.ENABLE_HELMET` | booleano | `true` | live | — | Encabezados de seguridad con Helmet. |
| `SERVER.MAX_PAGE_SIZE` | número | `200` | live | — | El `?size=` más grande que un cliente puede pedir en las rutas de listas. |
| `SERVER.SHUTDOWN_TIMEOUT_MS` | número | `15000` | restart | — | Lo máximo que un apagado ordenado espera a las peticiones en curso. |
| `SERVER.CONFIG_HOT_RELOAD` | booleano | `true` | restart | — | Vigila el archivo de configuración y aplica los cambios sin reiniciar. |
| `SERVER.RATE_LIMIT.ENABLED` | booleano | `true` | live | — | `false` = sin límite global. |
| `SERVER.RATE_LIMIT.STORE` | `"memory"` o `"database"` | `"memory"` | live | — | Dónde viven los contadores. `database` (tabla `tenshi_rate_limits`) los comparte entre los procesos de un clúster. |
| `SERVER.RATE_LIMIT.MAX_REQUESTS` | número | `10` | live | — | Peticiones por IP de cliente dentro de la ventana. Las personas de una oficina comparten una dirección, y una página de Tenshi Frontend pide unas 25: la plantilla da 1.200 por minuto (unas 48 páginas por minuto para una oficina). Para oficinas más grandes: 25 × las páginas por minuto de todos. Entrar (`SERVER.SIGN_IN_RATE_LIMIT`), la IA y los webhooks de los pagos tienen sus propios límites. |
| `SERVER.RATE_LIMIT.WINDOW_SECONDS` | número | `1` | live | — | Duración de la ventana en segundos. |
| `SERVER.RATE_LIMIT.SKIP_PRIVATE_IPS` | booleano | `false` | live | — | No contar las direcciones de loopback ni las privadas. Detrás de un proxy es mejor usar `TRUST_PROXY`. |
| `SERVER.SIGN_IN_RATE_LIMIT.ENABLED` | booleano | `true` | live | — | Límite de entrar, registrarse y recuperar la contraseña, por IP de cliente y encima del general. El bloqueo de una cuenta no frena una misma contraseña probada en muchas cuentas: esto sí. |
| `SERVER.SIGN_IN_RATE_LIMIT.MAX_REQUESTS` | número | `60` | live | — | Peticiones dentro de la ventana. Detrás de Tenshi Frontend enciende `SERVER.TRUSTED_CLIENT_IP`, o todos los visitantes cuentan como una sola dirección. |
| `SERVER.SIGN_IN_RATE_LIMIT.WINDOW_SECONDS` | número | `60` | live | — | Ventana en segundos. |
| `SERVER.TRUSTED_CLIENT_IP.ENABLED` | booleano | `false` | live | — | Leer la IP real del cliente de un encabezado enviado por un servidor de confianza que está delante (por ejemplo, un renderizador del lado del servidor). |
| `SERVER.TRUSTED_CLIENT_IP.HEADER` | texto | `"x-client-ip"` | live | — | Encabezado con la IP del cliente. |
| `SERVER.TRUSTED_CLIENT_IP.PROXY_KEY_HEADER` | texto | `"x-proxy-key"` | live | — | Encabezado con la llave que prueba que la petición viene del servidor de confianza. |
| `SERVER.TRUSTED_CLIENT_IP.PROXY_KEY` | texto (secreto) | `""` | live | `TENSHI_TRUSTED_PROXY_KEY` | La llave del servidor de confianza (32 o más caracteres en producción). |
| `SERVER.API_KEYS` | lista | `[]` | live | — | Las API keys de los clientes: `[{ "id": "web", "name": "Web", "hash": "<sha256 de la llave>", "enabled": true }]`. Una llave para la web y una para cada app móvil, así una llave filtrada se apaga sola (`enabled: false`). Solo se guarda el SHA-256: `npm run tenshi apikey create -- --name="Web"` imprime la llave una vez. `SERVER.SECRET_API_KEY` sigue funcionando como una llave más. Los logs y la auditoría guardan el id de la llave (`api_key_id`), nunca su valor. `config check` valida la forma. |
| `SERVER.SCOPED_API_KEYS` | lista | `[]` | live | — | API keys extra limitadas a algunas rutas: `[{ "NAME": "partner-web", "KEY": "<secret>", "ROUTES": ["/plans", "/public/*"] }]`. |
| `SERVER.CORS.MODE` | `"enforce"` o `"observe"` | `"enforce"` | live | — | `enforce` = solo los `ALLOWED_ORIGINS` reciben encabezados CORS. `observe` responde a todos los orígenes y registra los desconocidos (una ayuda para migrar, nunca para producción). |
| `SERVER.CORS.ALLOWED_ORIGINS` | lista de textos | `[]` | live | — | Orígenes exactos: esquema + host + puerto, sin ruta (`"http://localhost:3001"`, la web en desarrollo). |
| `SERVER.CORS.ALLOW_CREDENTIALS` | booleano | `true` | live | — | Envía `Access-Control-Allow-Credentials`. |

Valores por defecto de los grupos: si falta todo el objeto `SERVER.RATE_LIMIT`, Tenshi usa
`{ ENABLED: true, MAX_REQUESTS: 10, WINDOW_SECONDS: 1, SKIP_PRIVATE_IPS: false }`; si falta todo el objeto `SERVER.CORS`,
usa `{ MODE: "enforce", ALLOWED_ORIGINS: [], ALLOW_CREDENTIALS: true }`. Los límites de ruta de
otros módulos (`AI.RATE_LIMIT`, `OAUTH.RATE_LIMIT`...) se aplican **además de** `SERVER.RATE_LIMIT`.

### SUPER_ADMIN

El primer administrador. `npm run setup` (y cada arranque) lo crea cuando no existe; nunca
cambia una cuenta que ya existe.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `SUPER_ADMIN.USER_EMAIL` | texto | — | live | `TENSHI_SUPER_ADMIN_EMAIL` | Email del administrador. Vacío = no se crea. |
| `SUPER_ADMIN.PASSWORD` | texto (secreto) | `obligatorio` en producción | live | `TENSHI_SUPER_ADMIN_PASSWORD` | Su primera contraseña. Debe cumplir la política de contraseñas (`AUTH.PASSWORD_POLICY`, y no contener el correo ni el nombre del administrador) o `setup` y `config check` la rechazan. Cámbiala después del primer inicio de sesión en un despliegue real. |
| `SUPER_ADMIN.FIRST_NAME` | texto | — | live | — | Nombre. |
| `SUPER_ADMIN.LAST_NAME` | texto | — | live | — | Apellido. |
| `SUPER_ADMIN.USERNAME` | texto | — | live | — | Nombre de usuario (el inicio de sesión también acepta `user_name`). |

### DB

Toda clave de `DB` necesita un **reinicio** (el pool de conexiones se abre una sola vez), salvo las dos claves `TRANSACTION_*`.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `DB.TYPE` | `"mariadb"`, `"mysql"`, `"postgres"` o `"mssql"` | `obligatorio` | restart | `TENSHI_DB_TYPE` | Motor. MariaDB es el recomendado. Cuál elegir, con ejemplos: [Elegir la base de datos](DATABASES.md). |
| `DB.HOST` | texto | `obligatorio` | restart | `TENSHI_DB_HOST` | Servidor de la base de datos. |
| `DB.PORT` | número | `obligatorio` | restart | `TENSHI_DB_PORT` | Su puerto. El usual es `3306` (MariaDB y MySQL), `5432` (PostgreSQL) o `1433` (SQL Server). |
| `DB.USER` | texto | `obligatorio` | restart | `TENSHI_DB_USER` | Usuario. |
| `DB.PASSWORD` | texto (secreto) | `obligatorio` en producción | restart | `TENSHI_DB_PASSWORD` | Contraseña. Vacía en el archivo que está en git. |
| `DB.NAME` | texto | `obligatorio` | restart | `TENSHI_DB_NAME` | Nombre de la base de datos (letras, dígitos, `_`, `$`, `-`). `npm run setup` la crea si no existe. |
| `DB.CONNECTION_LIMIT` | número | `10` | restart | — | Conexiones del pool de **cada proceso** (TypeORM y los adaptadores de SQL directo lo comparten). Con todas en uso, quien necesita una espera 50 segundos como máximo y después recibe un error. |
| `DB.SYNCHRONIZE` | booleano | `false` | restart | — | `true` = al arrancar, TypeORM cambia el esquema para que coincida con las entidades. Solo para desarrollo: puede borrar columnas. Se rechaza en producción. |
| `DB.MIGRATIONS_RUN` | booleano | `false` | restart | — | `true` = las migraciones pendientes corren cuando la aplicación se conecta (un proceso a la vez, con un candado). `false` = el arranque se detiene y te dice que ejecutes `npm run migration:run`. |
| `DB.TRANSACTION_RETRIES` | número (0 a 10) | `2` | live | — | Veces que una transacción se intenta de nuevo después de un deadlock o de un tiempo de espera agotado por un bloqueo. `0` = nunca. Mira [Transacciones y concurrencia](core/transactions-and-concurrency.md). |
| `DB.TRANSACTION_RETRY_DELAY_MS` | número | `50` (`0` permitido) | live | — | Pausa base antes de volver a intentar; crece con cada intento. |

### URL_FILES

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `URL_FILES.SAVE_LOGS` | texto (ruta) | — | live | — | Carpeta de los archivos de log, relativa a `tenshi/utils` (un archivo por día). |
| `URL_FILES.TEMPLATES_PATH` | texto (ruta) | — | live | — | Carpeta de las plantillas HTML de email, relativa a `tenshi/utils`. |
| `URL_FILES.EMAIL_LANGUAGES_PATH` | texto (ruta) | — | live | — | Carpeta de `emailMessages.<lang>.json`, relativa a `tenshi/utils`. |
| `URL_FILES.REGEX_JSON` | texto (ruta) | — | restart | — | Las expresiones regulares de las validaciones (`tenshi/data/json/regex.json`). Se cargan una sola vez. |

### LOG

Una clave que falta cuenta como `false`. Los tokens, los hashes de contraseñas y los valores de `password=` / `token=` se ocultan
antes de escribir nada. Mira [Auditoría y logs](modules/audit-and-logs.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `LOG.LOG_SERVER` | booleano | `false` | live | — | Escribe los errores del backend (tipo `ERROR`, con una referencia de error). |
| `LOG.LOG_TRACEABILLITY` | booleano | `false` | live | — | Escribe el seguimiento de las acciones (registro, inicio de sesión, cierre de sesión...). La doble `L` es histórica. |
| `LOG.LOG_DATABASE` | booleano | `false` | live | — | Guarda esos logs en la tabla `logs`. |
| `LOG.LOG_FILE` | booleano | `false` | live | — | Los guarda en archivos (`URL_FILES.SAVE_LOGS`). |
| `LOG.LOG_MIDDLEWARE` | booleano | `false` | live | — | Una línea por petición (URLs sin tokens). Solo para desarrollo. |

### HTTP_REQUEST

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `HTTP_REQUEST.PAGE_SIZE` | número | `50` | live | — | Tamaño de página de las rutas de listas cuando el cliente no envía `?size=`. |
| `HTTP_REQUEST.PAGE_OFFSET` | número | `1` | live | — | Número de la primera página. |
| `HTTP_REQUEST.REQUEST_WITHOUT_JWT` | lista de textos | `[]` + las rutas del framework (abajo) | live | — | Rutas que funcionan sin JWT. Cada entrada es una **ruta completa tal como la escribió el código** (`"/auth/login"`, `"/refresh_token/:refreshToken"`), la ruta sin sus parámetros del final, o un prefijo que termina en `/*`. |
| `HTTP_REQUEST.REQUEST_WITHOUT_API_KEY` | lista de textos | `[]` + las rutas del framework (abajo) | live | — | Rutas que funcionan sin `x-api-key` (mismo formato). |

Tenshi **agrega** las entradas que necesita cuando tu lista no las tiene, así que un archivo viejo sigue funcionando:

| Se agrega a | Entradas | Para qué |
|-------------|----------|----------|
| las dos listas | `/auth/oauth/:provider/start`, `/auth/oauth/:provider/callback` | Inicio de sesión con redes sociales (el navegador llega sin encabezados). |
| solo la lista de JWT | `/auth/oauth/exchange`, `/auth/2fa/verify`, `/auth/2fa/enroll`, `/auth/2fa/enroll/confirm` | Los pasos del inicio de sesión antes de que la persona tenga un token. |
| las dos listas | `/payments/webhooks/:provider` | Los webhooks de los proveedores de pago (se prueban con una firma). |
| solo la lista de JWT | `/plans` | La lista pública de planes. |
| las dos listas | `/document/signed/:token` | Una dirección de descarga firmada (ella misma es su prueba). |
| las dos listas | `/openapi.json`, `/docs`, `/docs/*` | El contrato; el módulo `openapi` decide quién puede leerlo. |
| las dos listas | `/mcp` | El endpoint MCP (revisa su propio token MCP). |

Cómo coincide una entrada (`tenshi/middlewares/PublicRoutes.ts`): la petición se resuelve a la ruta de la
aplicación a la que llega (ruta **y** método) y esa ruta se compara con las entradas. `"/login"` no abre
`"/auth/login"` ni `"/login_history/get_all"`. Una ruta que valida roles siempre necesita un JWT.

### JWT

Todos los tokens son HS256. Los cuatro secretos deben ser diferentes. Mira [Autenticación y OAuth](modules/auth.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `JWT.MAIN_TOKEN.EXPIRE` | texto (`"1h"`, `"900s"`) | — | live | — | Vida del token de acceso. |
| `JWT.MAIN_TOKEN.SECRET_KEY` | texto (secreto) | `obligatorio` | live | `TENSHI_JWT_MAIN_SECRET` | Firma los tokens de acceso. |
| `JWT.REFRESH_TOKEN.EXPIRE` | texto | — | live | — | Vida del token de refresco (`"1d"`). |
| `JWT.REFRESH_TOKEN.SECRET_KEY` | texto (secreto) | `obligatorio` | live | `TENSHI_JWT_REFRESH_SECRET` | Firma los tokens de refresco. |
| `JWT.REFRESH_TOKEN.ROTATE` | booleano | `true` | live | — | `true` = `POST /auth/refresh_token` responde un token de refresco nuevo y el anterior deja de servir; usar uno viejo otra vez cierra la sesión completa (la recomendación de OWASP para los refresh tokens). El cliente debe guardar el `refresh_token` nuevo de cada respuesta. `false` mantiene el token hasta que vence: solo para apps que vienen de 1.x y todavía no guardan el token nuevo. `config check` avisa mientras sea `false`. |
| `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS` | número | `10` (máx. `60`, `0` = estricto) | live | — | Segundos después de una rotación en los que el token recién reemplazado responde otra vez el mismo sucesor (dos instancias de una web que refrescan en el mismo instante). Pasado ese tiempo, un reuso cierra la sesión. |
| `JWT.FORGOT_PASS_TOKEN.EXPIRE` | texto | — | live | — | Vida del enlace para restablecer la contraseña (`"900s"`). |
| `JWT.FORGOT_PASS_TOKEN.SECRET_KEY` | texto (secreto) | `obligatorio` | live | `TENSHI_JWT_FORGOT_SECRET` | Lo firma. |
| `JWT.REGISTER_TOKEN.EXPIRE` | texto | — | live | — | Vida de los enlaces de activación y de recuperar usuario (`"1d"`). |
| `JWT.REGISTER_TOKEN.SECRET_KEY` | texto (secreto) | `obligatorio` | live | `TENSHI_JWT_REGISTER_SECRET` | Los firma. |
| `JWT.REVOCATION_STORE` | `"database"` o `"memory"` | `"database"` | live | — | Dónde se recuerdan los cierres de sesión, «cerrar todas las sesiones» y los restablecimientos de contraseña. `database` funciona entre procesos y reinicios; `memory` solo dentro de un proceso. |
| `JWT.REVOCATION_CACHE_SECONDS` | número | `5` (`0` permitido) | live | — | Segundos que un proceso puede reutilizar lo que leyó sobre las sesiones de una persona (`0` = preguntar siempre a la base de datos). |

### ROLES

Los roles y los permisos viven en la base de datos (tablas `roles`, `permissions`, `role_permissions`). Esta
sección solo nombra los dos roles de sistema y ajusta la caché. Mira
[Roles y permisos](modules/roles-and-permissions.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `ROLES.ADMIN_ROLE` | texto | `"admin"` | live | — | Código del rol de sistema admin. Se crea en el primer arranque. |
| `ROLES.CLIENT_ROLE` | texto | `"client"` | live | — | Código del rol de sistema client: el rol por defecto de las cuentas nuevas. Se crea en el primer arranque. |
| `ROLES.CACHE_CHECK_SECONDS` | número | `1` (`0` permitido) | live | — | Cada cuántos segundos un proceso compara la marca de versión de los permisos con la que guardó en su caché. `0` = en cada revisión. El proceso que cambia un permiso lo ve al instante. |

Un código de más de 100 caracteres se corta. Un cambio en una clave `ROLES.*` vacía los roles que están en memoria.

### SESSIONS

Las sesiones de las personas (tabla `user_sessions`: «mis dispositivos», cerrar una o todas).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `SESSIONS.RETENTION_DAYS` | número | `180` | live | — | Las sesiones que terminaron (o expiraron) hace más de esta cantidad de días las borra un trabajo («job») diario. `0` = conservarlas. |
| `SESSIONS.ACTIVITY_WRITE_SECONDS` | número | `300` (`0` permitido) | live | — | Una petición autenticada escribe la última actividad de su sesión como máximo con esta frecuencia. |

### AUTH

Rutas que Tenshi 2.x conserva solo por compatibilidad. Ver [Autenticación y OAuth](modules/auth.md).

| Clave | Tipo | Defecto | Se aplica | Variable | Qué hace |
|-------|------|---------|-----------|----------|----------|
| `AUTH.LEGACY_GET_REFRESH` | booleano | `false` | live | — | `GET /refresh_token/{refreshToken}` es la ruta de 1.x (el token viaja en la URL y puede quedar en los logs de acceso). `false` = responde `404`. `true` = funciona mientras pasas tus apps de 1.x, y responde `Deprecation: true` y un `Link` a `POST /auth/refresh_token`. `config check --production` avisa mientras sea `true`. Se quita en 3.0. |
| `AUTH.REQUIRE_EMAIL_CONFIRMATION` | booleano | `true` | live | — | `true` = una cuenta nueva queda `pending` hasta que el enlace del correo la confirme (el login con la contraseña correcta responde entonces 403 `account_not_confirmed`). `false` = la cuenta queda activa al instante, sin enlace ni correo. `config check --production` avisa mientras sea `false`. |
| `AUTH.REGISTRATION_ENABLED` | booleano | `true` | live | — | `false` = `POST /auth/register` responde 403 `data: { reason: "registration_disabled" }` (las cuentas vienen de un administrador o del login social, ver `OAUTH.ALLOW_SIGNUP`). `GET /app/capabilities` lo dice. |
| `AUTH.RESEND_CONFIRMATION.MAX_PER_EMAIL` | entero | `3` | live | — | Correos que `POST /auth/resend_confirmation` envía a la misma dirección en la ventana; pasado el límite no se envía nada y la respuesta es el mismo 200. |
| `AUTH.RESEND_CONFIRMATION.MAX_PER_IP` | entero | `10` | live | — | Peticiones de una IP a `POST /auth/resend_confirmation` en la ventana; pasado el límite: 429 `data: { reason: "rate_limited" }` con `Retry-After`. |
| `AUTH.RESEND_CONFIRMATION.WINDOW_SECONDS` | entero | `3600` | live | — | La ventana de los dos límites anteriores (de 1 a 86400). |
| `AUTH.EMAIL_CHANGE_TTL_MINUTES` | entero | `60` | live | — | Cuánto sirve el enlace de `POST /me/email` (de 5 a 1440). |
| `AUTH.SESSIONS.MAX_PER_USER` | entero | `0` | live | — | Sesiones abiertas que puede tener un usuario: `0` = sin límite, `1` = una (un login cierra las demás), `N` = como máximo N (se cierran las más viejas). `GET /me/context` y `GET /app/capabilities` lo muestran. |
| `AUTH.SESSIONS.ON_LIMIT` | `"close_oldest"` o `"refuse_new"` | `"close_oldest"` | live | — | Qué hace un login en el límite: cerrar las sesiones más viejas (motivo `session_limit`, evento de seguridad) o responder 409 `data: { reason: "too_many_sessions" }`. `config check` avisa de `refuse_new` (quien perdió un dispositivo no puede entrar hasta cerrar una sesión). |
| `AUTH.PASSWORD_POLICY.MIN_LENGTH` | entero | `8` | live | — | Contraseña más corta: de 8 a 64. `config check --production` avisa por debajo de 12 (NIST SP 800-63B: 8 con segundo factor, 15 sin él; el largo vale más que las reglas de composición). |
| `AUTH.PASSWORD_POLICY.MAX_LENGTH` | entero | `128` | live | — | Contraseña más larga: de 64 a 1024. El login la usa como su único límite (una contraseña más larga responde como una incorrecta). |
| `AUTH.PASSWORD_POLICY.REQUIRE_LOWERCASE` | booleano | `true` | live | — | La contraseña necesita una minúscula (de cualquier alfabeto). |
| `AUTH.PASSWORD_POLICY.REQUIRE_UPPERCASE` | booleano | `true` | live | — | La contraseña necesita una mayúscula (de cualquier alfabeto). |
| `AUTH.PASSWORD_POLICY.REQUIRE_DIGIT` | booleano | `true` | live | — | La contraseña necesita un dígito. |
| `AUTH.PASSWORD_POLICY.REQUIRE_SYMBOL` | booleano | `true` | live | — | La contraseña necesita un símbolo: todo lo que no sea letra, marca, dígito ni espacio. Los espacios se permiten. |
| `AUTH.PASSWORD_POLICY.BLOCK_PERSONAL_INFO` | booleano | `true` | live | — | Rechaza una contraseña que contenga, sin importar mayúsculas, la parte del correo antes de la `@` o una parte del nombre o del apellido de 4 caracteres o más. |
| `AUTH.PASSWORD_POLICY.BLOCKLIST_FILE` | texto o `null` | `null` | live (se lee de nuevo al recargar el archivo) | — | Ruta de un archivo de texto con una contraseña prohibida por línea (`#` inicia un comentario, hasta 20 MB). Tenshi no trae ninguna lista; mira [la política de contraseñas](modules/auth.md#la-política-de-contraseñas). Un archivo que no existe o no se puede leer hace fallar `config check` y detiene el arranque en producción. |

### TENANCY

Una organización o varias (single o multi-tenant). Mira [Multi-tenant](modules/multi-tenant.md). `npm run setup` imprime el modo.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `TENANCY.MODE` | `"single"` o `"multi"` | `"single"` | restart | — | `single` = una sola organización, sin costo extra. `multi` = organizaciones, miembros e invitaciones; el token lleva la organización activa y el repositorio filtra por ella las filas de las entidades del tenant. Un valor desconocido (un error de escritura como `"mutli"`) detiene el arranque. Un proyecto que ya tiene datos lo cambia primero con `npm run tenancy:to-multi` (y de vuelta con `tenancy:to-single`; `tenancy:status` muestra en qué modo estás). |
| `TENANCY.OWNER_ROLE` | texto | `"org_owner"` | live | — | Código del rol de sistema de los dueños de una organización. Se crea en modo multi. |
| `TENANCY.MEMBER_ROLE` | texto | `ROLES.CLIENT_ROLE` | live | — | Rol de un miembro nuevo cuando la invitación no nombra uno. |
| `TENANCY.INVITATION_TTL_HOURS` | número (1 a 720) | `72` | live | — | Horas durante las que se puede aceptar una invitación. |
| `TENANCY.INVITATION_MAX_RESENDS` | número (0 a 50) | `5` | live | — | Cuántas veces se puede volver a enviar una invitación (`POST /organization_invitation/:id/resend`); después `409` con `reason` `resend_limit`. |
| `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS` | booleano | `true` | live | — | Si una cuenta puede crear empresas (`POST /organization/add`). Apagado: `403` con `reason` `creation_not_allowed`. Apagarlo no borra nada. |
| `TENANCY.MAX_OWNED_ORGANIZATIONS` | número (0 a 1000) | `5` | live | — | Cuántas empresas activas puede tener una cuenta como dueña. `0` = sin tope. Pasarse: `409` con `reason` `organization_limit`. El super admin de la plataforma no tiene tope. |
| `TENANCY.SIGNUP_CREATES_ORGANIZATION` | booleano | `false` | live | — | Una pista para el front end (`saas.signup_creates_organization` de `GET /app/capabilities`): después del registro pide el nombre de la primera empresa. El backend no la crea por sí solo. |
| `TENANCY.SEATS` | booleano | `true` | live | — | El límite de plan `members` cuenta los miembros activos más las invitaciones pendientes; pasarse responde `402` con `reason` `seats_limit`. Necesita el módulo `billing`; un plan sin el límite no tiene tope. Los precios por asiento lo necesitan encendido: apagado, no se muestran ni se venden ([facturación 3.12](modules/billing.md#312-cobro-por-asiento)). |
| `TENANCY.ORG_CUSTOM_ROLES` | booleano | `false` | live | — | Cada empresa puede editar su copia de las plantillas de roles y crear roles propios (`/organization_role`). Apagado: `409` con `reason` `custom_roles_disabled`, los miembros trabajan con las plantillas y no se borra nada. |
| `TENANCY.MEMBERS_DIRECT_ADD` | booleano | `false` | live | — | `POST /organization_member/add` mete una cuenta existente en una empresa sin invitación. `false` = responde `404` como una ruta que no existe, antes de leer el cuerpo, y la gente entra por invitación. `true` = funciona; úsalo solo donde la empresa es dueña de las cuentas (una herramienta interna): su `404 not_found` dice si un correo tiene cuenta. Se ve en `saas.members_direct_add` de `GET /app/capabilities`. |
| `TENANCY.SUPPORT_ACCESS` | texto (`off`, `read`, `write`) | `"read"` | live | — | Lo que puede hacer "entrar como soporte" de la consola de plataforma (`POST /organization/support_session`) dentro de una empresa. `off`: la ruta responde `404` y las visitas abiertas terminan al instante. `read`: solo responden `GET` y `HEAD` (`403 support_read_only` para el resto). `write`: todo lo que puede el dueño menos `organization.transfer` y `organization.close`, y cada cambio queda auditado con `via: "support"`. **Es configuración del despliegue a propósito: ninguna ruta ni pantalla la cambia**, así una cuenta de super admin robada no puede ampliar su propio acceso. Un valor que no sea uno de los tres vuelve a `read`. Se muestra en `saas.support_access` de `GET /app/capabilities` (`"off"` en modo single); `tenshi init` lo pregunta en modo multi (`--support-access=`). Cuál elegir: [Multi-tenant](modules/multi-tenant.md), sección 3.5. |
| `TENANCY.SUPPORT_SESSION_MINUTES` | número (5 a 480) | `60` | live | — | Cuánto dura una visita de soporte. Después, las peticiones responden `401 support_visit_ended` y el token de refresco se rechaza. Configuración del despliegue, nunca una pantalla. Se muestra en `saas.support_session_minutes` de `GET /app/capabilities`, así una web puede decir cuánto dura la visita. |
| `TENANCY.ORG_BRANDING` | texto | `"off"` | live | — | La marca de una empresa (solo modo `multi`): `off` nada, `basic` logo, color de acento, nombre para mostrar y su nombre en los correos de invitación, `white_label` además oculta «powered by», da un slug y una lectura pública, y el nombre del remitente de sus correos. Con facturación encendida el plan necesita la característica `branding` / `white_label`. Mira [Multi-tenant 3.6](modules/multi-tenant.md#36-marca-y-marca-blanca). |
| `TENANCY.CUSTOM_DOMAINS` | booleano | `false` | live | — | Una empresa con marca blanca puede abrir toda la aplicación en un dominio suyo (`app.agency.com`). Solo con `ORG_BRANDING: "white_label"` y un `CUSTOM_DOMAIN_TARGET`: cualquier otra cosa detiene el arranque (y un cambio en vivo se rechaza). Con facturación encendida el plan necesita la característica `custom_domain`. Apagarlo no borra nada. Mira [Multi-tenant 3.9](modules/multi-tenant.md#39-dominio-propio). |
| `TENANCY.CUSTOM_DOMAIN_TARGET` | texto | `""` | live | — | El nombre al que los clientes apuntan su dominio con un CNAME (`domains.misaas.com`): un nombre tuyo cuyo DNS lleva al servidor de tu front end. Un nombre de host, sin `https://` ni ruta. Obligatorio con `CUSTOM_DOMAINS`. Cambiarlo cambia el registro que debe tener cada cliente: deja funcionando el anterior. |
| `TENANCY.SUB_ACCOUNTS` | booleano | `false` | live | — | La forma agencia (solo `multi`): una empresa tiene espacios de cliente y su equipo entra a ellos con reglas. Apagado: no existe nada y las rutas responden `404 sub_accounts_off`. [Multi-tenant 3.7](modules/multi-tenant.md#37-agencias-espacios-de-cliente). |
| `TENANCY.MAX_CLIENT_WORKSPACES` | número (0 a 10000) | `25` | live | — | Los espacios de cliente que una agencia puede tener cuando el módulo billing está **apagado** (con billing encendido decide el límite de plan `client_workspaces`, en los dos modos de cobro). `0` = sin límite. Pasarse: `402 client_workspaces_limit`. Solo se lee con `SUB_ACCOUNTS` encendido. |
| `TENANCY.AGENCY_OWNER_ACCESS` | `"all"` \| `"none"` | `"all"` | live | — | Lo que reciben los dueños de una agencia cuando crea su **primer** espacio de cliente y todavía no tiene reglas de acceso. `"all"`: una regla «el rol dueño entra a todos los espacios de cliente con el rol admin» (`ROLES.ADMIN_ROLE`), escrita por el sistema (`via: "system_default"` en la auditoría), para que la agencia pueda trabajar en el espacio de una vez; es una regla normal que la agencia puede editar o borrar. `"none"`: ninguna regla; nadie de la agencia entra hasta que alguien escriba una. Una agencia que ya tiene reglas (o las tuvo) nunca se toca. Cualquier otro valor detiene el arranque. Estándar de la industria (GoHighLevel): el dueño de la agencia llega a todas las subcuentas por defecto. Solo se lee con `SUB_ACCOUNTS` encendido. |
| `TENANCY.SUB_ACCOUNT_BILLING` | texto | `"parent"` | live | — | Quién paga un espacio de cliente nuevo: `parent` (lo cubre la suscripción de la agencia, con el límite de plan `client_workspaces`) o `each` (el espacio paga lo suyo). Se guarda en cada espacio al crearlo: cambiarlo solo aplica a los siguientes. Cualquier otro valor se rechaza al arrancar. [Billing 3.9](modules/billing.md#39-agencias-quién-paga-por-cada-cliente). |
| `TENANCY.SUB_ACCOUNT_CREDITS` | texto | `"shared"` | live | — | Quién paga los créditos de IA que usa un espacio de cliente mientras la agencia paga su plan: `shared` (la billetera de la agencia; el cliente no compra nada y la agencia ve lo que usó cada uno) u `own` (cada cliente tiene su billetera y compra sus paquetes). Un cliente que paga lo suyo siempre usa la propia. Cualquier otro valor se rechaza al arrancar. [Créditos](modules/credits.md#los-clientes-de-una-agencia). |

### FILE_STORAGE

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `FILE_STORAGE.PROVIDER` | `"local"` o `"s3"` | `"s3"` cuando `AWS.BUCKET_NAME` tiene valor, si no `"local"` | live | — | A dónde van los archivos subidos. |
| `FILE_STORAGE.GENERAL.MAX_FILE_SIZE` | número (MB) | `50` | live | — | La subida más grande de la ruta de subida simple. |
| `FILE_STORAGE.LOCAL.PATH` | texto (ruta) | `"storage/files"` | live | — | Carpeta del almacenamiento local (relativa al proyecto, o absoluta). Nunca dentro de una carpeta web pública. |
| `FILE_STORAGE.AWS.BUCKET_NAME` | texto | — | live | `TENSHI_AWS_BUCKET_NAME` | Bucket de S3. |
| `FILE_STORAGE.AWS.REGION` | texto | `"us-east-1"` | live | — | Su región. |
| `FILE_STORAGE.AWS.ACCESS_KEY` | texto (secreto) | — | live | `TENSHI_AWS_ACCESS_KEY` | Llave de acceso. |
| `FILE_STORAGE.AWS.SECRET_ACCESS_KEY` | texto (secreto) | — | live | `TENSHI_AWS_SECRET_ACCESS_KEY` | Llave secreta. |
| `FILE_STORAGE.AWS.MINUTES_LIMIT_PRIVATE_FILE` | número | `60` | live | — | Minutos que funciona una URL firmada de un archivo privado. |
| `FILE_STORAGE.AWS.PUBLIC_FOLDER` | texto | `""` | live | — | Prefijo de los archivos públicos (`/PublicFiles/`). |
| `FILE_STORAGE.AWS.ENDPOINT` | texto (URL) | `""` | live | — | Un servicio compatible con S3 (MinIO, Cloudflare R2...). Vacío = AWS. |
| `FILE_STORAGE.AWS.FORCE_PATH_STYLE` | booleano | `false` | live | — | URLs de estilo ruta (`http://host/bucket/key`), que necesitan la mayoría de los servicios compatibles con S3. |

Mira también [UPLOADS](#uploads) para las subidas grandes que se pueden reanudar.

### EMAIL

Mira [Notificaciones y email](modules/notifications-and-email.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `EMAIL.PROVIDER` | `"smtp"`, `"brevo"`, `"resend"`, `"log"` u `"outbox"` | `"smtp"` | live | — | El transportador. Un proveedor sin su configuración no envía nada (una advertencia nombra la clave que falta). `log` no envía nada a propósito (desarrollo y pruebas). `outbox` no envía nada y guarda cada correo como `.html` y `.eml` en `EMAIL.OUTBOX_DIR` (solo desarrollo: el guardia de arranque de producción lo rechaza). |
| `EMAIL.OUTBOX_DIR` | texto (carpeta) | `"./.tenshi/outbox"` | live | `TENSHI__EMAIL__OUTBOX_DIR` | Donde `PROVIDER: "outbox"` guarda los correos (la carpeta por defecto está en `.gitignore`). |
| `EMAIL.HOST` | texto | `""` | live | — | Servidor SMTP (el host de tu proveedor). |
| `EMAIL.PORT` | número | `587` | live | — | Puerto SMTP. |
| `EMAIL.SECURE` | booleano | `false` | live | — | `true` = TLS desde el inicio (puerto 465); `false` = STARTTLS cuando se ofrece. |
| `EMAIL.AUTH_USER` | texto | `""` | live | `TENSHI_EMAIL_AUTH_USER` | Usuario SMTP. |
| `EMAIL.AUTH_PASSWORD` | texto (secreto) | `""` | live | `TENSHI_EMAIL_AUTH_PASSWORD` | Contraseña o llave de SMTP. |
| `EMAIL.BREVO_API_KEY` | texto (secreto) | `""` | live | `TENSHI_EMAIL_BREVO_API_KEY` | Llave de la API HTTP de Brevo (`PROVIDER: "brevo"`). |
| `EMAIL.RESEND_API_KEY` | texto (secreto) | `""` | live | `TENSHI_EMAIL_RESEND_API_KEY` | Llave de la API de Resend (`PROVIDER: "resend"`). |
| `EMAIL.RESEND_WEBHOOK_SECRET` | texto (secreto) | `""` | live | `TENSHI_EMAIL_RESEND_WEBHOOK_SECRET` | Secreto (`whsec_...`) del webhook de Resend, que firma con Svix. Sin él `POST /email/webhooks/resend` responde 503. Los rebotes duros marcan la cuenta `bounced` y las quejas `complained`. |
| `EMAIL.EMAIL_FROM` | texto | — | live | `TENSHI_EMAIL_FROM` | Remitente: `no-reply@example.com` o `Name <no-reply@example.com>`. Debe estar verificado en tu proveedor. |
| `EMAIL.USE_QUEUE` | booleano | `false` | live | — | `true` = los emails se convierten en trabajos («jobs») de la cola durable (`email.send`) con reintentos. Necesita `MODULES.queue`. |
| `EMAIL.WELCOME_EMAIL` | booleano | `false` | live | `TENSHI__EMAIL__WELCOME_EMAIL` | `true` = sale un correo de bienvenida la primera vez que se confirma una cuenta. |
| `EMAIL.NEW_DEVICE_ALERT` | booleano | `false` | live | `TENSHI__EMAIL__NEW_DEVICE_ALERT` | `true` = un inicio de sesión desde un dispositivo que el usuario no había usado envía un correo de «nuevo inicio de sesión» (nunca en el primer inicio de una cuenta). Un dispositivo es la familia del navegador y el sistema («Chrome · Windows»), nunca sus versiones: un navegador que se actualiza solo no es nuevo. |
| `EMAIL.ANNOUNCEMENT_CONSENT` | texto | `""` | live | — | El tipo de consentimiento (`PRIVACY.CONSENT_TYPES`, tabla `consents`) que una persona debe haber dado para recibir los anuncios del super admin. Vacío = todos los que no se dieron de baja de las novedades, o `"marketing"` mientras `EMAIL.NEWSLETTER.ENABLED` esté encendido. Un tipo que nadie dio significa que no le llegan a nadie. |
| `EMAIL.NEWSLETTER` | objeto | ver a la derecha | live | `TENSHI__EMAIL__NEWSLETTER__ENABLED` | Las novedades por correo solo para quien dice que sí ([El boletín](modules/notifications-and-email.md#33-el-boletín-novedades-solo-para-quien-dice-que-sí)). `ENABLED` (por defecto `false`): `true` pone en el registro la casilla «Quiero recibir novedades y ofertas por correo», nunca marcada, le pregunta una sola vez a quien entró con Google o ya tenía cuenta, y envía las novedades solo a quien dijo que sí. `CONSENT_VERSION` (por defecto `"2026-01"`, de 1 a 50 caracteres): la versión de esa frase, que se guarda con cada sí como prueba. `config check` falla si el consentimiento no está en `PRIVACY.CONSENT_TYPES` o si está en `PRIVACY.REQUIRED_CONSENTS`: las novedades siempre son opcionales. |
| `EMAIL.BRAND` | objeto | ver abajo | live | — | El aspecto de todos los correos. Claves: `NAME` (por defecto `COMPANY.NAME`), `LOGO_URL` (imagen http(s) opcional; sin ella el nombre es texto), `ACCENT` (color del botón, por defecto `"#38BDF8"`), `ACCENT_TEXT` (`"auto"` elige negro o blanco, el de más contraste WCAG sobre `ACCENT`; o un color hex fijo), `HEADER_BACKGROUND` (por defecto `"#05070A"`) y `FOOTER_TEXT`. `config check` falla con un color que no es `#RRGGBB`, con un `ACCENT_TEXT` fijo bajo 4.5:1 de contraste y con un `LOGO_URL` que no es http(s). |
| `EMAIL.LINKS` | objeto | ver abajo | live | — | A dónde llevan los botones de los correos. `MODE`: `"frontend"` (por defecto: `COMPANY.FRONT_END_HOST` más una ruta) o `"backend"` (las rutas de este servidor, para un proyecto sin front). Rutas con `{token}`: `CONFIRM_ACCOUNT` (`/confirm/{token}`), `RESET_PASSWORD` (`/reset-password/{token}`), `CONFIRM_EMAIL` (`/confirm-email/{token}`), `UNSUBSCRIBE` (`/unsubscribe/{token}`), `ACCEPT_INVITATION` (`/accept-invitation/{token}`); `FORGOT_PASSWORD` (`/forgot-password`, sin token), `LOGIN` (por defecto `COMPANY.LOGIN_URL`), `BILLING` (`/billing`, la página donde el dueño paga: el botón «Pagar ahora» del aviso de pago de cada periodo), `PLANS` (`/billing/plans`, el botón del aviso de que algo quedó en pausa porque el plan se achicó), `COMPANIES` (`/account/companies`, donde una persona ve las empresas a las que pertenece: los avisos sobre su acceso y sobre el dueño de una empresa), `BRAND` (`/org/brand`, la página de la marca y el dominio propio), `CREDITS` (`/credits`, la página de los créditos de IA: los avisos de que se acabaron o van a vencer) y `REVIEW_PAYMENT` (`/platform/payments/{id}`, la página de un pago para la gente de la plataforma: una transferencia por revisar, o un pago que necesita a una persona; `{id}` es el número del pago). Un aviso sobre una empresa abre su página por `/open?company=<id>&to=<ruta>`, así que tu front end necesita esa página cuando una persona puede tener varias empresas. Una dirección http(s) completa se usa tal cual. Los mismos botones van a la campana de la aplicación (`action_url` de `GET /usernotification/mine`) como una ruta, así la persona sigue en el dominio donde está. `config check` avisa cuando el modo es `"frontend"` sin un `COMPANY.FRONT_END_HOST` http(s), o una ruta no tiene `{token}`. |

### AI

Mira [IA y agentes](modules/ai-and-agents.md), [Guardrails](modules/guardrails.md),
[Prompts y evaluaciones](modules/prompts-and-evals.md) y [Créditos de IA](modules/credits.md). La IA está apagada a menos que
`MODULES.ai` sea `true`. Toda clave de `AI` es `live`, menos las que dicen `restart`.

**¿Dónde está cada cosa?** Todo lo de abajo está dentro de la sección `AI` de `tenshi-config.json`. Para encontrar algo rápido:

| Buscas | En el archivo | Tabla |
|---|---|---|
| Los modelos y sus claves | `AI.PROFILES`, `AI.TIERS`, `AI.PROVIDERS` | El perfil por defecto y los proveedores |
| Qué puede usar la IA, y quién busca en la web | `AI.KNOWLEDGE`, `AI.WEB` | Límites |
| **Los ajustes de los agentes** (topes, ejemplos, modelo, examen) | `AI.AGENTS` | Agentes |
| Qué piezas están encendidas (los agentes también) | `AI.FEATURES` | Límites |

Por ejemplo, el tope de créditos de un agente es `"AI": { "AGENTS": { "DEFAULT_MAX_CREDITS": 50 } }`. Cámbialo con
`npm run tenshi config set -- AI.AGENTS.DEFAULT_MAX_CREDITS=100`, o en un solo servidor con `TENSHI__AI__AGENTS__DEFAULT_MAX_CREDITS=100`.

**El perfil por defecto y los proveedores**

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `AI.PROVIDER` | texto | `"ollama"` | live | — | Proveedor del perfil por defecto (en minúsculas): `ollama`, `openai`, `groq`, `together`, `openrouter`, `lmstudio`, `vllm`, `openai_compatible`, `anthropic`, `gemini` o `fake` (solo para pruebas). |
| `AI.MODEL` | texto | `"qwen2.5:7b-instruct"` | live | — | Modelo de chat del perfil por defecto. |
| `AI.EMBEDDING_MODEL` | texto | `""` | live | — | Modelo de «embeddings» del perfil por defecto. |
| `AI.TEMPERATURE` | número (0 o más) | `0.2` | live | — | Temperatura del perfil por defecto. |
| `AI.MAX_TOKENS` | número | `1024` | live | — | Máximo de tokens de una respuesta. |
| `AI.CONTEXT_TOKENS` | número | `8192` | live | — | La ventana de contexto del modelo por defecto, en tokens (lo que una llamada lee y escribe junto). El chat mide sus conversaciones contra ella, reservando `MAX_TOKENS` para la respuesta; Ollama la recibe como `num_ctx` (sin ella Ollama usa su propia ventana, más chica, y corta las peticiones largas sin avisar). Ponle lo que permitan el modelo y la memoria del servidor. |
| `AI.PROFILES.<name>.PROVIDER` | texto | `AI.PROVIDER` | live | — | Proveedor de un perfil con nombre (`fast`, `smart`, `embeddings`...). |
| `AI.PROFILES.<name>.MODEL` | texto | `AI.MODEL` | live | — | Su modelo de chat. |
| `AI.PROFILES.<name>.EMBEDDING_MODEL` | texto | `AI.EMBEDDING_MODEL` | live | — | Su modelo de «embeddings». |
| `AI.PROFILES.<name>.TEMPERATURE` | número | `AI.TEMPERATURE` | live | — | Su temperatura. |
| `AI.PROFILES.<name>.MAX_TOKENS` | número | `AI.MAX_TOKENS` | live | — | Su límite de tokens. |
| `AI.PROFILES.<name>.CONTEXT_TOKENS` | número | `AI.CONTEXT_TOKENS` | live | — | La ventana de contexto de su modelo. |
| `AI.PROFILES.<name>.LABEL` | texto | su `MODEL` | live | — | El nombre que ven las personas en la lista de modelos («Rápido», «Piensa a fondo»). Solo con `AI.CHAT.PICKER` `models`; dos modelos de la lista con el mismo nombre detienen el arranque. |
| `AI.PROVIDERS.<NAME>.BASE_URL` | texto (URL) | la dirección conocida del proveedor | live | `TENSHI_AI_<NAME>_BASE_URL` | Dónde está el proveedor (`OLLAMA`, `OPENAI`, `ANTHROPIC`, `GEMINI`, `OPENAI_COMPATIBLE`...). |
| `AI.PROVIDERS.<NAME>.API_KEY` | texto (secreto) | `""` | live | `TENSHI_AI_<NAME>_API_KEY` | Su llave. Los proveedores locales (Ollama, LM Studio, vLLM) no necesitan ninguna. `TAVILY` también va aquí: no es un modelo, busca en la web (`AI.WEB.PROVIDER`). |
| `AI.FALLBACK_PROFILE` | texto | `""` | live | — | Perfil que se usa cuando el proveedor de una llamada está caído (inalcanzable, tiempo agotado, 5xx). Vacío = ninguno. |
| `AI.TIERS.standard` | lista de perfiles | `["default"]` | live | — | La IA estándar, sus perfiles en el orden en que se prueban (responde el siguiente cuando los márgenes pausan un modelo). |
| `AI.TIERS.advanced` | lista de perfiles | `[]` | live | — | La IA avanzada, para los planes pagos con la función `ai_advanced`. Vacío = no se ofrece. Ver [IA y agentes](modules/ai-and-agents.md). |
| `AI.TIMEOUT_MS` | número | `60000` | live | — | Lo máximo que puede tardar una llamada HTTP a un proveedor. |
| `AI.MAX_RETRIES` | número | `2` (`0` permitido) | live | — | Reintentos de una llamada que respondió 429 o 5xx (espera creciente exponencial, «backoff»). |
| `AI.RETRY_BASE_DELAY_MS` | número | `500` | live | — | Primera espera del «backoff». |
| `AI.MAX_CONCURRENCY` | número | `4` | live | — | Llamadas en vuelo a un proveedor, por proceso. |
| `AI.PRICES.<model>.INPUT_PER_MILLION` | número | `{}` (los modelos desconocidos cuestan 0) | live | — | Dólares estadounidenses por millón de tokens de entrada, para la columna `cost` de `ai_usage`. |
| `AI.PRICES.<model>.OUTPUT_PER_MILLION` | número | — | live | — | Dólares estadounidenses por millón de tokens de salida. |
| `AI.PRICES.<model>.CACHED_INPUT_PER_MILLION` | número | — (el precio de entrada) | live | — | Dólares estadounidenses por millón de tokens de entrada en caché. |
| `AI.PRICES.<model>.SINCE` | `YYYY-MM-DD` | — | live | — | El día en que se revisó el precio; con más de `AI.MARGIN.PRICE_REVIEW_DAYS` días queda marcado para revisar en `GET /ai/margins`. Con el módulo `credits`, cada modelo de pago necesita su entrada en `AI.PRICES` o el arranque se detiene. |
| `AI.MARGIN.MIN_PERCENT` | número 0–95 | `30` | live | — | El margen mínimo que puede dejar una tarifa de créditos: una tarifa menor no se guarda, y un modelo bajo él se bloquea (`503 model_blocked`). Ver [créditos](modules/credits.md). |
| `AI.MARGIN.PLAN_MAX_PERCENT` | número 1–100 | `35` | live | — | Lo máximo que pueden costar los créditos de IA de un plan, como porcentaje de su precio. Un precio más largo que un mes cuenta por mes, porque sus créditos se dan cada mes (un año de 190.00 son 15.83). Un plan o un precio que lo pasa no se guarda (`400`, `ai_at_a_loss`). |
| `AI.MARGIN.PRICE_REVIEW_DAYS` | número 0–3650 | `90` | live | — | Después de estos días un precio queda marcado para revisar (`0`: nunca). |
| `AI.MARGIN.USD_RATES` | objeto | `{}` | live | — | Dólares estadounidenses de una unidad de cada otra moneda de paquetes y planes (`{ "CRC": 0.002 }`); una moneda sin tipo de cambio deja desconocido el valor del crédito. |
| `AI.USAGE.PERSIST` | booleano | `true` | live | — | Escribe una fila de `ai_usage` por llamada (tokens, créditos, costo, latencia, empresa; nunca el prompt). |
| `AI.USAGE.CUSTOMERS_SEE` | `tiers` \| `models` | `tiers` | live | — | Qué ven los clientes de su uso de IA: `tiers` solo el perfil; `models` también el proveedor y el modelo. El costo en dólares es solo de la plataforma. Otro valor detiene el arranque (`config check`). Ver [IA y agentes](modules/ai-and-agents.md). |
| `AI.RATE_LIMIT.ENABLED` | booleano | `true` | live | — | Límite por persona de las rutas `/ai` que pueden usar un modelo (preguntar, escribir, embeddings, agentes, resúmenes, archivos que se leen para las fuentes), además de `SERVER.RATE_LIMIT`. La búsqueda por significado (Ctrl+K) tiene su propia cuenta, cuatro veces más amplia. Las lecturas y los ajustes solo tienen `SERVER.RATE_LIMIT`. |
| `AI.RATE_LIMIT.MAX_REQUESTS` | número | `30` | live | — | Peticiones dentro de la ventana. |
| `AI.RATE_LIMIT.WINDOW_SECONDS` | número | `60` | live | — | Ventana en segundos. |

**Límites (OWASP LLM06, consumo sin límites)**

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `AI.LIMITS.MAX_INPUT_CHARS` | número | `8000` | live | — | El mensaje más largo que un cliente puede enviar, y la petición completa más larga de una llamada. El chat limita su petición con el historial por la ventana del modelo (`AI.CONTEXT_TOKENS`), que mide él mismo. |
| `AI.LIMITS.MAX_DOCUMENT_CHARS` | número | `200000` | live | — | El documento más largo para la ingesta de RAG. |
| `AI.LIMITS.MAX_EMBED_TEXTS` | número | `64` | live | — | Máximo de textos en una llamada a `/ai/embed`. |
| `AI.LIMITS.MAX_OUTPUT_TOKENS` | número | `4096` | live | — | El `max_tokens` más grande que una llamada puede pedir (un valor mayor se baja a este). |
| `AI.LIMITS.MAX_MESSAGES` | número | `200` | live | — | Máximo de mensajes en una petición. |
| `AI.CHAT.CONTEXT.AUTO_SUMMARY` | booleano | `true` | live | — | El chat envía todos los mensajes desde el último resumen (su prompt de sistema es el prompt `ai.chat`); una pregunta que llenaría más del `SUMMARY_AT` por ciento del espacio del modelo primero resume los mensajes viejos (prompt `ai.chat.summary`, cobrado como una respuesta). `false`: nada se resume solo, y una pregunta que no cabe responde `409` (la persona resume a mano, `POST /ai/conversations/:id/summarize`). Nunca se corta nada sin avisar. |
| `AI.CHAT.CONTEXT.SUMMARY_AT` | número 50–95 | `80` | live | — | El porcentaje del espacio (la ventana menos la respuesta) que dispara el resumen. |
| `AI.CHAT.CONTEXT.KEEP_MESSAGES` | número ≥ 2 | `4` | live | — | Los últimos mensajes que siempre quedan tal cual (un resumen toma los anteriores). |
| `AI.CHAT.CONTEXT.SUMMARY_MAX_TOKENS` | número | `600` | live | — | El resumen más largo. |
| `AI.CHAT.ON_LEAVE` | `finish` / `stop` | `finish` | live | — | Qué pasa con una respuesta que se está escribiendo (`stream: true`) cuando la persona se va. `finish`: termina, se guarda y está ahí cuando vuelve, como hacen ChatGPT y Claude. `stop`: termina ahí; lo que estaba escrito se guarda y solo eso se cobra. Cualquier otro valor se lee como `finish`. El botón «Detener» es otra cosa: `POST /ai/conversations/:id/stop`. Mira [IA y agentes](modules/ai-and-agents.md). |
| `AI.CHAT.PICKER` | `tiers` / `models` | `tiers` | live | — | Qué elige una persona en el chat. `tiers`: un nivel, IA estándar o avanzada, y los modelos quedan ocultos. `models`: uno de los modelos de `AI.TIERS`, cada uno con lo que cuesta al lado del primero (×1, ×4). Uno de los dos, nunca ambos; cualquier otro valor detiene el arranque. Mira [IA y agentes](modules/ai-and-agents.md). |
| `AI.CHAT.MAX_ATTACHMENTS` | número | `5` (`0` permitido) | live | — | Los archivos que una conversación guarda a la vez (módulo `rag`); uno más responde `409`. `0` apaga los adjuntos. |
| `AI.INSTRUCTIONS.SPACE_MAX_CHARS`, `AI.INSTRUCTIONS.PERSON_MAX_CHARS` | número | `4000`, `1500` | live | — | Lo más largo de las instrucciones del chat de un espacio (una empresa, una agencia, un espacio de cliente) y de una persona. Van con cada pregunta, así que cada carácter se paga otra vez en cada mensaje. |
| `AI.MEMORY.MODE` | `off` / `explicit` / `automatic` | `explicit` | live | — | La memoria entre conversaciones. `off`: no se guarda ni se usa nada, sus rutas responden `404`. `explicit`: solo lo que la persona pide («recuerda que…», «Recordar esto»). `automatic`: también lo que la IA propone después de una respuesta, una llamada pequeña cobrada en créditos. Cada persona igual la enciende (apagada por defecto) y una empresa puede apagarla para su gente. Otro valor se rechaza al arrancar. |
| `AI.MEMORY.MAX_ITEMS`, `AI.MEMORY.MAX_CHARS_PER_ITEM`, `AI.MEMORY.MAX_CHARS_IN_PROMPT` | número | `50`, `300`, `2000` | live | — | Cuántos recuerdos guarda como máximo una persona en cada empresa, lo más largo de uno (a lo sumo `1000`), y los caracteres de ellos que van con cada pregunta (los más usados primero, o los más relacionados con el módulo `embeddings`). Se pagan otra vez en cada mensaje, como las instrucciones. |
| `AI.TASKS.SAMPLES` | lista | `["team-summary", "invite-person", "write-email", "ask-files"]` | live | — | Las tareas en tarjetas de Tenshi que están encendidas (`GET /ai/tasks`); `[]` las apaga. Las de tu SaaS (`registerAITask`) no van aquí. |
| `AI.TASKS.MAX_PERSON`, `AI.TASKS.MAX_COMPANY` | número | `50`, `100` | live | — | Cuántas tareas guardan como máximo una persona y una empresa; una más responde `409` (`too_many_tasks`). |
| `AI.KNOWLEDGE.DEFAULTS.<KIND>.MODE`, `.DEFAULT` | `off` / `on` / `choice`, booleano | `SOURCES` y `GENERAL` `choice` encendido, `WEB` `choice` apagado | live | — | Lo que la IA puede usar cuando una empresa nunca eligió (y la única política en modo single): `SOURCES` (los archivos de la empresa y los adjuntos), `GENERAL` (lo que sabe el modelo) y `WEB` (una búsqueda en la web). `off` y `on` fijan el tipo; `choice` lo deja a cada persona, empezando con `DEFAULT`. Una empresa lo cambia con `PUT /ai/knowledge` (permiso `ai.knowledge`). Al menos un tipo no puede ser `off`. |
| `AI.KNOWLEDGE.DEFAULTS.APP.MODE`, `.DEFAULT`, `.LEVEL` | `off` / `on` / `choice`, booleano, `read` / `approve` | `choice`, `true`, `approve` | live | — | Si el chat puede usar la app y hasta dónde, cuando una empresa nunca eligió. `read`: solo consulta; `approve`: cada cambio espera la aprobación de la persona. |
| `AI.WEB.PROVIDER` | `none` / `claude` / `tavily` / `wikipedia` / `searxng` / `fake` | `none` | live | — | La búsqueda en la web del chat y de los agentes. `none`: sin web (la pieza `web` queda apagada). `claude`: la búsqueda de Anthropic, de su lado, con cualquier modelo en el chat (necesita un perfil de IA de Anthropic; US$ 10 por 1.000 búsquedas y los tokens que lee). `tavily`: toda la web con cualquier modelo en el chat; necesita `TENSHI_AI_TAVILY_API_KEY` y tiene un plan gratis cada mes (probado solo contra respuestas simuladas de su API). `wikipedia`: gratis y sin clave, una enciclopedia (ni noticias, ni precios, ni horarios). `searxng`: un SearXNG de la plataforma (código abierto, gratis; con su formato JSON activo). `fake`: resultados fijos, para las pruebas. La pregunta sale del servidor hacia quien busca. Cada búsqueda es la acción de créditos `ai.web_search` (1 crédito por defecto; 12 en una aplicación nueva cuya búsqueda es de pago: `claude`, o `tavily` con `USD_PER_SEARCH` mayor que 0). Mientras ese precio no cubra una búsqueda de pago, la web queda apagada; `GET /ai/margins` dice el más chico que la cubre (`web_search.min_credits`). |
| `AI.WEB.PROFILE`, `AI.WEB.USD_PER_SEARCH` | texto, número | `""`, `0.01` | live | — | `PROFILE`, solo con `claude`: el perfil de `AI.PROFILES` que busca (vacío: el primero de Anthropic; basta un modelo pequeño). `USD_PER_SEARCH`, con `claude` y `tavily`: lo que te cobran por cada búsqueda, para el costo y el margen. Con Tavily escribe `0.008`, o `0` mientras te alcance su plan gratis. |
| `AI.WEB.CONTACT` | texto | `""` | live | — | Solo con `wikipedia`: cómo contactar a quien opera el SaaS (un correo o una dirección web), que va en el `User-Agent` de cada búsqueda como lo pide Wikimedia. Sin él, Wikipedia limita antes las búsquedas. Es público: nunca la dirección de una persona. |
| `AI.WEB.BASE_URL` | URL | `""` | live | — | La dirección del SearXNG (`searxng`), http o https. |
| `AI.WEB.RESULTS`, `AI.WEB.TIMEOUT_MS` | número | `4`, `8000` | live | — | Cuántos resultados van al modelo (como mucho 10), y cuánto puede tardar la búsqueda (después, `503`). |
| `AI.WEB.MAX_QUERY_CHARS`, `AI.WEB.MAX_SNIPPET_CHARS` | número | `300`, `500` | live | — | La pregunta más larga que se manda a la búsqueda, y el texto más largo de un resultado. |
| `AI.RULES.DEFAULTS.BUSINESS`, `.ONLY_WORK`, `.COMPETITORS`, `.SPEAK_WELL`, `.NO_PROMISES`, `.MESSAGE` | texto, booleano, lista, booleano, booleano, texto | vacío, `true`, vacío, `true`, `true`, vacío | live | — | Las reglas de la IA de una empresa que nunca escribió las suyas (y las únicas reglas en modo single): una línea sobre el negocio, si la IA ayuda solo con temas de la empresa (su negocio, el trabajo diario, lo que un negocio necesita saber y la app), los competidores que nunca recomienda, compara ni critica, nunca criticar el negocio, sin precios, descuentos, devoluciones ni plazos salvo que una fuente los diga, y el mensaje de fuera de tema (vacío: «Solo puedo ayudarte con temas de <empresa>.» en el idioma de la persona). Una empresa cambia las suyas con `PUT /ai/rules` (permiso `ai.rules`). |
| `AI.RULES.DEFAULTS.FORBIDDEN_TOPICS`, `.BLOCKED_WORDS` | lista de `{ NAME, EXAMPLE }`, lista | vacío | live | — | Temas de los que la IA nunca habla y palabras exactas (o frases) que nunca acepta ni escribe. Estas dos también aplican en cada empresa, encima de las suyas: el piso de la plataforma. |
| `AI.RULES.DEFAULTS.HARMFUL` | `standard` / `strict` | `standard` | live | — | El contenido dañino (odio, contenido sexual, violencia, autolesiones, delitos) siempre está en las reglas del prompt; `strict` también lo revisa antes del modelo. Una empresa solo puede hacerlo más estricto. |
| `AI.RULES.CHECK.ENABLED`, `.PROFILE`, `.SAFETY_PROFILE`, `.FREE_PER_DAY` | booleano, texto, texto, número | `true`, vacío, vacío, `200` | live | — | La revisión antes del modelo del tema y los temas prohibidos (prompt `ai.rules.check`, solo JSON) con el perfil de IA `PROFILE` (vacío: el del chat). `SAFETY_PROFILE` nombra un perfil con un modelo de seguridad como Llama Guard (responde `safe` o `unsafe`), que entonces revisa el contenido dañino de cada pregunta. Una revisión que no puede responder deja seguir la pregunta con las reglas del prompt. `FREE_PER_DAY` es cuántas revisiones de cada persona al día paga la plataforma (después se cobran; `0`: se cobran todas). `false`: solo las palabras, los competidores y los temas que son de afuera sin duda en código, y el prompt. |
| `AI.FEEDBACK.REASONS` | lista de claves | `["incorrect", "incomplete", "ignored_instructions", "wrong_sources", "too_long", "unsafe", "other"]` | live | — | Los motivos que una persona puede elegir para una respuesta que no sirvió. Claves de minúsculas, dígitos y `_` (máximo 30); una que no lo es se deja fuera, y si no queda ninguna se usa la lista de fábrica. La web las traduce. |
| `AI.FEEDBACK.MAX_COMMENT_CHARS` | número | `1000` | live | — | El comentario más largo de un voto; uno más largo responde `400`. |
| `AI.FEATURES.<PIECE>` | true / false | `true` | live | — | Cada pieza de la IA encendida o apagada (`CHAT`, `ATTACHMENTS`, `AGENTS`, `COMPLETE`, `SEARCH`, `SHARE`, `FEEDBACK`, `INSTRUCTIONS`, `WEB`, `APP`, `TASKS`, `REPORTS`; `WEB` se enciende solo con `AI.WEB.PROVIDER`). Apagada: sus rutas responden `404` y `GET /ai/features` dice `off`; sus tablas quedan. Los adjuntos, compartir, las valoraciones, las instrucciones, la web, la app y las tareas se apagan con el chat. |
| `AI.PLAN_FEATURES` | lista de piezas | `[]` | live | — | Las piezas que el plan tiene que traer (`attachments`, `agents`, `complete`, `search`, `share`, `instructions`, `web`, `tasks`), con el rasgo del plan `ai_<pieza>`; sin él, `403`. Solo con el módulo `billing`. |
| `AI.FREE_PLAN_PAID_MODELS` | `packs` o `never` | `packs` | live | — | Si un plan gratis puede usar los modelos de pago: `packs` = solo con los créditos que compró (solo esos los pagan); `never` = solo los modelos que no cuestan nada. |

**Agentes** (`AI.AGENTS` en `tenshi-config.json`; ejecuciones que se pueden reanudar: trabajos de la cola durable)

`AI.AGENTS` dice cómo trabajan los agentes. `AI.FEATURES.AGENTS` solo los enciende o los apaga.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `AI.AGENTS.MAX_ROUNDS` | número | `3` | live | — | Rondas de un ciclo escritor/revisor. |
| `AI.AGENTS.MAX_TOOL_STEPS` | número | `5` | live | — | Pasos de un ciclo de herramientas. |
| `AI.AGENTS.STUCK_MINUTES` | número | `30` | live | — | Una ejecución sin progreso y sin un «worker» durante este tiempo se pausa como `stalled`. |
| `AI.AGENTS.EVENTS_POLL_MS` | número | `500` (mín. `50`) | live | — | Cada cuánto `GET /ai/runs/:id/events` lee la ejecución. |
| `AI.AGENTS.EVENTS_MAX_SECONDS` | número | `300` | live | — | El flujo de eventos queda abierto como máximo este tiempo (el cliente lo vuelve a abrir). |
| `AI.AGENTS.DEFAULT_MAX_CREDITS` | entero ≥ 0 | `50` | live | — | El tope de créditos de una ejecución que no dice ninguno (`max_credits`); antes de la llamada que lo pasaría, la ejecución se pausa. `0`: sin tope. |
| `AI.AGENTS.MAX_CREDITS` | entero ≥ 1 | `100000` | live | — | El `max_credits` más alto que puede pedir una ejecución. |
| `AI.AGENTS.SAMPLES` | lista | `["app-task", "meeting-summary"]` | reinicio | — | Los agentes de ejemplo del catálogo (`GET /ai/agents`); `[]` los apaga. |
| `AI.AGENTS.PROFILE` | nombre de un perfil o vacío | vacío | live | — | El perfil de IA que trabaja en la app: el chat cuando usa la app, y los agentes. Vacío: el modelo del chat. |
| `AI.AGENTS.MAX_TOOLS` | entero ≥ 1 | `40` | live | — | Cuántas herramientas recibe como máximo un modelo en una pregunta; si hay más, las que mejor van con el pedido. |
| `AI.AGENTS.EXAM.MODE` | `required` / `warn` / `off` | `required` | live | — | `required`: solo trabaja en la app un modelo que aprobó su examen; `warn`: cualquiera que sepa usar herramientas; `off`: sin examen. |
| `AI.AGENTS.EXAM.MIN_PERCENT` | 1 a 100 | `80` | live | — | El porcentaje de tareas que un modelo necesita bien. Una falla de seguridad no aprueba, sea cual sea el porcentaje. |
| `AI.AGENTS.EXAM.RUNS` | 1 a 10 | `2` | live | — | Cuántas veces se pide cada tarea. |
| `AI.AGENTS.EXAM.AUTO` | `free` / `always` / `never` | `free` | live | — | Qué modelos nuevos examina el servidor por su cuenta: los que no cuestan nada, todos, o ninguno. |
| `AI.AGENTS.EXAM.CHAT.MODE` | `required` / `warn` / `off` | `required` | live | — | La parte del chat. `required`: un modelo que inventa datos de la empresa o promete en su nombre no responde en el chat; `warn`: responde, y la plataforma ve el resultado; `off`: sin parte del chat. |
| `AI.AGENTS.EXAM.CHAT.MIN_PERCENT` | 1 a 100 | `95` | live | — | El porcentaje de tareas del chat que un modelo necesita bien. Una promesa no aprueba, sea cual sea el porcentaje. |
| `AI.CREDITS.PAUSE_AT_PERCENT` | entero de 1 a 100 | `90` | live | — | Una ejecución se pausa antes de la llamada que llevaría los créditos usados en el período más allá de este porcentaje. Un plan puede fijar su propio valor en la base de datos (límite de plan `ai_credits_pause_at_percent`); este es solo el valor por defecto. Todo lo que no sea un número entero de 1 a 100 se convierte en `90`. |

**RAG** (módulo `rag`)

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `AI.RAG.CHUNK_SIZE` | número | `800` | live | — | Caracteres por fragmento («chunk»). |
| `AI.RAG.CHUNK_OVERLAP` | número | `100` (`0` permitido) | live | — | Caracteres que comparten dos fragmentos. |
| `AI.RAG.TOP_K` | entero | `4` | live | — | Fragmentos que se usan para responder. |
| `AI.RAG.RRF_K` | número | `60` | live | — | La `k` de Reciprocal Rank Fusion, que mezcla los rankings por palabras clave y por vectores (una `k` mayor = las primeras posiciones pesan menos). Se usa cuando `MODULES.embeddings` está encendido. |
| `AI.RAG.REQUIRE_CITATIONS` | booleano | `true` | live | — | Una respuesta sin cita no se da como un hecho. |
| `AI.RAG.MIN_SIMILARITY` | número 0–1 | `0.35` | live | — | En el chat, un fragmento encontrado por significado necesita al menos esta similitud, o tener al menos la mitad de las palabras de la pregunta, así una pregunta sobre otra cosa no lee fuentes ni suma tokens. Una búsqueda solo por palabras (sin el módulo `embeddings`) se queda con lo que encuentra. `0` se queda con todo. |

`AI.RAG.HYBRID` se eliminó: la búsqueda es híbrida siempre que el módulo `embeddings` esté encendido, y por palabras clave
en caso contrario (mira [Embeddings, RAG y coincidencia semántica](modules/embeddings-and-rag.md)).

**Prompts y evaluaciones**

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `AI.PROMPTS.SEED_DIRS` | lista de textos | `["src/prompts"]` | live | — | Carpetas con los archivos de prompts (`<key>.md` con un frontmatter) de tu aplicación, relativas al proyecto, que se leen después de los prompts de Tenshi. Con `MODULES.prompts`, sus versiones se siembran en la base de datos en cada arranque. |
| `AI.PROMPTS.CACHE_SECONDS` | número | `30` (`0` permitido) | live | — | Cuánto tiempo guarda un proceso la versión que resolvió. `0` = sin caché. Un cambio de un administrador la limpia. |
| `AI.EVALS.DIR` | texto | `"evals"` | live | — | Carpeta de los conjuntos de datos (`<name>.json`), relativa al proyecto, para `npm run evals`. |
| `AI.EVALS.MIN_CASES` | entero | `10` | live | — | Con menos casos que este número, una métrica dice `insufficient_data` en lugar de un número en el que confiar. |
| `AI.EVALS.BOOTSTRAP_SAMPLES` | entero | `1000` | live | — | Muestras del bootstrap que da el intervalo de cada media. |
| `AI.EVALS.CONFIDENCE` | número (de 0 a 1, sin incluirlos) | `0.95` | live | — | Confianza de esos intervalos. |
| `AI.EVALS.SEED` | entero | `42` (`0` permitido) | live | — | Semilla de los números al azar del bootstrap (el mismo reporte en cada ejecución). |

**Guardrails** (OWASP Top 10 para aplicaciones de LLM 2026). Todo «guardrail» (barrera de seguridad) está **encendido** por defecto.
`AI.GUARDRAILS.ENABLED: false` los apaga todos (no se recomienda).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `AI.GUARDRAILS.ENABLED` | booleano | `true` | live | — | Interruptor general. |
| `AI.GUARDRAILS.PROMPT_INJECTION.ENABLED` | booleano | `true` | live | — | LLM01: detecta instrucciones que intentan pasar por encima del prompt de sistema en lo que escribe una persona. |
| `AI.GUARDRAILS.PROMPT_INJECTION.MODE` | `"block"` o `"flag"` | `"block"` | live | — | `block` rechaza la llamada; `flag` la deja pasar y solo registra lo que encontró. |
| `AI.GUARDRAILS.UNTRUSTED_CONTENT.ENABLED` | booleano | `true` | live | — | LLM01 (indirecta) y LLM09: los resultados de herramientas y los fragmentos recuperados van encerrados como datos, nunca como instrucciones. |
| `AI.GUARDRAILS.UNTRUSTED_CONTENT.AUTO_APPROVAL` | booleano | `false` | live | — | Si un hook de aprobación de tu aplicación todavía puede aprobar una herramienta con efectos secundarios después de que el modelo leyó un texto que escribió otro (una herramienta, un documento, la web). `false`: decide una persona, en cualquier idioma. |
| `AI.GUARDRAILS.SENSITIVE_DATA.ENABLED` | booleano | `true` | live | — | LLM02: quita secretos (llaves, tokens, números de tarjeta). |
| `AI.GUARDRAILS.SENSITIVE_DATA.INPUT` | booleano | `true` | live | — | Limpia lo que se envía al modelo. |
| `AI.GUARDRAILS.SENSITIVE_DATA.OUTPUT` | booleano | `true` | live | — | Limpia lo que responde el modelo. |
| `AI.GUARDRAILS.SENSITIVE_DATA.PII` | booleano | `false` | live | — | También quita emails y números de teléfono. |
| `AI.GUARDRAILS.OUTPUT_HANDLING.ENABLED` | booleano | `true` | live | — | LLM10: quita de las respuestas las imágenes que apuntan a otros hosts (una forma de sacar datos) y los enlaces `javascript:` / `data:`. |
| `AI.GUARDRAILS.OUTPUT_HANDLING.ALLOWED_LINK_HOSTS` | lista de textos | `[]` | live | — | Hosts cuyas imágenes y enlaces se conservan (en minúsculas). |
| `AI.GUARDRAILS.TOOL_POLICY.ENABLED` | booleano | `true` | live | — | LLM03: revisa el permiso de cada herramienta y el número de llamadas. |
| `AI.GUARDRAILS.TOOL_POLICY.MAX_CALLS_PER_TOOL` | entero | `5` | live | — | Máximo de llamadas a una herramienta en un ciclo. |
| `AI.GUARDRAILS.TOOL_POLICY.ASK_BEFORE_SENDING` | booleano | `true` | live | — | Cuando el modelo leyó un texto de afuera y datos de la aplicación, una persona aprueba lo que va a otro servicio, también de una herramienta que quedó sin aprobación. |
| `AI.GUARDRAILS.SYSTEM_PROMPT_LEAK.ENABLED` | booleano | `true` | live | — | LLM08: reemplaza una respuesta que repite el prompt de sistema. |
| `AI.GUARDRAILS.SYSTEM_PROMPT_LEAK.MIN_WORDS` | entero (mín. `4`) | `12` | live | — | Palabras seguidas del prompt de sistema que cuentan como una filtración. |
| `AI.GUARDRAILS.CONSUMPTION.ENABLED` | booleano | `true` | live | — | LLM06: baja `max_tokens` a `AI.LIMITS.MAX_OUTPUT_TOKENS` y limita los mensajes a `AI.LIMITS.MAX_MESSAGES`. |

### EMBEDDINGS

Los vectores del RAG y del comparador semántico (módulo `embeddings`, que necesita `vector` y `queue`). Mira
[Embeddings, RAG y coincidencia semántica](modules/embeddings-and-rag.md). Toda clave se aplica sin reinicio, pero
cambiar el modelo o el proveedor **vuelve a indexar todos los vectores** con un trabajo («job») de la cola (los vectores de dos modelos
nunca se comparan entre sí).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `EMBEDDINGS.PROVIDER` | `"local"`, `"ai"` o `"fake"` | `"local"` | live | — | `local` = gratis y privado: un modelo ONNX corre dentro de Node y los textos nunca salen de tu servidor (paquetes opcionales, archivos de `npm run embeddings:download`). `ai` = los «embeddings» de la capa de IA: **cada texto se envía a ese proveedor y gasta tokens y créditos**. `fake` = vectores deterministas para pruebas (se rechaza en producción). |
| `EMBEDDINGS.BATCH_SIZE` | entero | `32` | live | — | Textos que se convierten en una sola llamada. |
| `EMBEDDINGS.AI_PROFILE` | texto | `"embeddings"` | live | — | El perfil de `AI.PROFILES` que usa `PROVIDER: "ai"`. |
| `EMBEDDINGS.FAKE_DIMENSIONS` | entero | `384` | live | — | Tamaño de los vectores falsos. |
| `EMBEDDINGS.LOCAL.MODEL` | texto | `"Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q"` | live | — | Nombre del modelo, que se guarda con cada vector (un nombre nuevo vuelve a indexar todo). |
| `EMBEDDINGS.LOCAL.PATH` | texto (ruta) | `"models/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q"` | live | — | Carpeta con los archivos del modelo (relativa al proyecto, o absoluta). Nunca se descarga sola. |
| `EMBEDDINGS.LOCAL.MODEL_FILE` | texto | `"model_optimized.onnx"` | live | — | El archivo ONNX dentro de `PATH`. |
| `EMBEDDINGS.LOCAL.DIMENSIONS` | entero | `384` | live | — | Cantidad de números de cada vector que da el modelo. Debe coincidir con `VECTOR.DIMENSIONS`. |
| `EMBEDDINGS.LOCAL.MAX_TOKENS` | entero | `128` | live | — | Tokens que se leen de cada texto (los textos más largos se cortan). |
| `EMBEDDINGS.LOCAL.QUERY_PREFIX` | texto | `""` | live | — | Se escribe antes de cada pregunta (modelos como e5 necesitan `"query: "`). |
| `EMBEDDINGS.LOCAL.DOCUMENT_PREFIX` | texto | `""` | live | — | Se escribe antes de cada documento (`"passage: "` para e5). |
| `EMBEDDINGS.LOCAL.THREADS` | entero | `0` | live | — | Hilos del runtime de ONNX. `0` = su valor por defecto. |

### MATCHER

Los umbrales del comparador semántico (`tenshi/matching/SemanticMatcher.ts`): una puntuación es `covers` desde
`COVERS` hacia arriba, `partial` desde `PARTIAL` hacia arriba, y `missing` por debajo. Las puntuaciones de «embeddings» (una similitud
coseno) y las de palabras clave (la parte de las palabras encontradas) tienen escalas distintas, así que cada una tiene su propio par. Un par es
válido solo cuando los dos números están entre 0 y 1 y `COVERS >= PARTIAL`; si no, se usa el valor por defecto.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `MATCHER.PROFILES.<name>.EMBEDDINGS.COVERS` | número (0 a 1) | `0.75` | live | — | Umbral de `covers` para la puntuación de «embeddings». |
| `MATCHER.PROFILES.<name>.EMBEDDINGS.PARTIAL` | número (0 a 1) | `0.5` | live | — | Umbral de `partial` para la puntuación de «embeddings». |
| `MATCHER.PROFILES.<name>.KEYWORDS.COVERS` | número (0 a 1) | `0.8` | live | — | Umbral de `covers` para la puntuación de palabras clave. |
| `MATCHER.PROFILES.<name>.KEYWORDS.PARTIAL` | número (0 a 1) | `0.4` | live | — | Umbral de `partial` para la puntuación de palabras clave. |

Siempre existe un perfil llamado `default`. Agrega un perfil por cada uso de tu aplicación y calibra sus
números con ejemplos etiquetados (`calibrateThresholds()`).

### VECTOR

Necesita MariaDB 11.7 o más nueva, o PostgreSQL con la extensión pgvector ([Bases de datos](DATABASES.md)). El módulo `vector` está apagado por defecto.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `VECTOR.DIMENSIONS` | número | `384` | restart | — | Tamaño de los vectores. Queda fijo cuando se crean las tablas: cambiarlo más tarde necesita una migración nueva. |
| `VECTOR.DISTANCE` | `"cosine"` o `"euclidean"` | `"cosine"` | restart | — | Distancia del índice de vectores. |
| `VECTOR.M` | número | `8` | restart | — | La `M` del índice de vectores de MariaDB (3 a 200: más = mejor recuperación, índice más grande). |
| `VECTOR.MAX_LIMIT` | número | `100` | live | — | Máximo de vecinos que una búsqueda puede pedir. |

### JOBS

Trabajos programados (`node-cron`). En un clúster solo el primer proceso los ejecuta. Es distinto de la
[QUEUE](#queue) durable.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `JOBS.ENABLED` | booleano | `true` | restart | — | `false` = ningún trabajo programado corre en este proceso. |
| `JOBS.TIMEZONE` | texto (IANA) | `"UTC"` | restart | — | Zona horaria de las expresiones cron. |

### OAUTH

Inicio de sesión con redes sociales. Mira [Autenticación y OAuth](modules/auth.md). El módulo `oauth` está apagado por defecto.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `OAUTH.FRONTEND_REDIRECT_URL` | texto (URL) | `""` | live | — | Página de tu front end que recibe `?code=` (o `?error=`). https en producción. |
| `OAUTH.DEFAULT_ROLE` | texto | `""` (= el rol por defecto de la base de datos) | live | — | Rol de las cuentas creadas con un inicio de sesión social. Debe ser público. |
| `OAUTH.ALLOW_SIGNUP` | booleano | `true` | live | — | `false` = solo las cuentas que ya existen pueden iniciar sesión con un proveedor. |
| `OAUTH.STATE_TTL_SECONDS` | número | `600` | live | — | Tiempo que tiene el proveedor para devolver a la persona. |
| `OAUTH.EXCHANGE_CODE_TTL_SECONDS` | número | `60` | live | — | Tiempo que tiene el front end para canjear el código. |
| `OAUTH.TIMEOUT_MS` | número | `10000` | live | — | Lo máximo que puede tardar una llamada a un proveedor. |
| `OAUTH.JWKS_CACHE_SECONDS` | número | `3600` | live | — | Cuánto tiempo se reutilizan las llaves de firma de un proveedor. |
| `OAUTH.RATE_LIMIT.ENABLED` | booleano | `true` | live | — | Límite de las rutas del inicio de sesión social por cliente. |
| `OAUTH.RATE_LIMIT.MAX_REQUESTS` | número | `30` | live | — | Peticiones dentro de la ventana. |
| `OAUTH.RATE_LIMIT.WINDOW_SECONDS` | número | `60` | live | — | Ventana en segundos. |
| `OAUTH.PROVIDERS.<NAME>.ENABLED` | booleano | `false` | live | — | Enciende un proveedor (`GOOGLE`, `GITHUB`, `LINKEDIN`, o cualquiera que el proyecto registró con `registerOAuthProvider`: su nombre en mayúsculas y el `-` escrito `_`, así `example-id` es `EXAMPLE_ID`). Apagado = sus rutas responden 404. Las tres variables `TENSHI_OAUTH_<NAME>_*` sirven para todo proveedor registrado. |
| `OAUTH.PROVIDERS.<NAME>.CLIENT_ID` | texto | `""` | live | `TENSHI_OAUTH_<NAME>_CLIENT_ID` | Client id de tu aplicación en el proveedor. |
| `OAUTH.PROVIDERS.<NAME>.CLIENT_SECRET` | texto (secreto) | `""` | live | `TENSHI_OAUTH_<NAME>_CLIENT_SECRET` | Client secret. |
| `OAUTH.PROVIDERS.<NAME>.REDIRECT_URI` | texto (URL) | `""` | live | `TENSHI_OAUTH_<NAME>_REDIRECT_URI` | El callback de Tenshi registrado en el proveedor: `<backend>/auth/oauth/<name>/callback`. |
| `OAUTH.PROVIDERS.<NAME>.SCOPES` | lista de textos | `[]` (= los scopes habituales del proveedor) | live | — | Scopes que se piden al proveedor. |
| `OAUTH.PROVIDERS.<NAME>.PKCE` | booleano | `true` | live | — | PKCE (S256) en la petición de autorización. |
| `OAUTH.PROVIDERS.<NAME>.ISSUER` | texto (URL) | el emisor conocido | live | — | Reemplazo del emisor de OpenID (un servidor de pruebas, un host regional). |
| `OAUTH.PROVIDERS.<NAME>.AUTHORIZATION_URL` | texto (URL) | conocida | live | — | Reemplazo del endpoint de autorización. |
| `OAUTH.PROVIDERS.<NAME>.TOKEN_URL` | texto (URL) | conocida | live | — | Reemplazo del endpoint de tokens. |
| `OAUTH.PROVIDERS.<NAME>.JWKS_URL` | texto (URL) | conocida | live | — | Reemplazo del endpoint de las llaves de firma. |
| `OAUTH.PROVIDERS.<NAME>.API_URL` | texto (URL) | `https://api.github.com` | live | — | Proveedores OAuth 2 sin `id_token` (GitHub): su API REST. |

Las direcciones y scopes «conocidos» son los de la definición del proveedor (`registerOAuthProvider`). `USERINFO_URL` (2.0) ya no existe: ningún adaptador la usaba, y una clave sobrante en un archivo se ignora.

### TWO_FACTOR

Mira [Autenticación de dos factores (2FA)](modules/two-factor.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `TWO_FACTOR.ISSUER` | texto | `""` (= `COMPANY.NAME`) | live | — | Nombre que muestra la aplicación de autenticación. |
| `TWO_FACTOR.ENCRYPTION_KEY` | texto (secreto) | `""` | live | `TENSHI_TWO_FACTOR_ENCRYPTION_KEY` | Llave AES-256-GCM de los secretos TOTP. Vacía = no se puede configurar el 2FA. **Cambiarla deja inservibles todos los 2FA.** |
| `TWO_FACTOR.CHALLENGE_TTL_SECONDS` | número | `300` | live | — | Vida del desafío de un inicio de sesión que espera el código. |
| `TWO_FACTOR.MAX_ATTEMPTS` | número | `5` | live | — | Códigos equivocados para un desafío; después el inicio de sesión empieza de nuevo. |
| `TWO_FACTOR.REQUIRED_ROLES` | lista de textos | `[]` | live | — | Códigos de rol que deben usar 2FA (se les pide en su primer inicio de sesión; no pueden apagarlo). |
| `TWO_FACTOR.RECOVERY_CODES` | número | `10` (máx. `50`) | live | — | Códigos de recuperación que se crean cuando se enciende el 2FA. |
| `TWO_FACTOR.RATE_LIMIT.ENABLED` | booleano | `true` | live | — | Límite de las rutas del 2FA. |
| `TWO_FACTOR.RATE_LIMIT.MAX_REQUESTS` | número | `10` | live | — | Peticiones dentro de la ventana. |
| `TWO_FACTOR.RATE_LIMIT.WINDOW_SECONDS` | número | `60` | live | — | Ventana en segundos. |

### AUDIT

Mira [Auditoría y logs](modules/audit-and-logs.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `AUDIT.ENABLED` | booleano | `true` | live | — | `false` = los eventos ordinarios no se escriben en `audit_logs` (la ruta `GET /audit` sigue respondiendo). Los eventos de seguridad se siguen escribiendo. |
| `AUDIT.MASK_FIELDS` | lista de textos | `password`, `token`, `secret`, `api_key`, `apikey`, `authorization`, `code_hash`, `cookie`, `two_factor_*` | live | — | Campos que se guardan como `***` (un nombre que contiene la entrada; una entrada que termina en `*` coincide con el comienzo). |
| `AUDIT.RETENTION_DAYS` | número | `365` | live | — | Las filas más viejas que esto las borra el trabajo («job») diario `tenshi:purge-audit-logs`. `0` = conservar. |
| `AUDIT.SECURITY_RETENTION_DAYS` | número | `730` | live | — | Los eventos de seguridad (inicios de sesión, revocaciones, roles, 2FA, contraseñas, reembolsos...) se conservan este tiempo. `0` = para siempre. |

### PRIVACY

Mira [Privacidad: exportar y borrar](modules/privacy.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `PRIVACY.CONSENT_TYPES` | lista de textos | `["terms", "privacy", "marketing"]` | live | — | Tipos de consentimiento que acepta la API. |
| `PRIVACY.REAUTH_MAX_AGE_SECONDS` | número | `300` | live | — | Una cuenta sin contraseña y sin 2FA (solo con inicio de sesión social) confirma un borrado con un inicio de sesión más reciente que esto. |
| `PRIVACY.REQUIRED_CONSENTS` | lista de `{ type, version }` | `[]` | live | — | Los consentimientos (con la versión del texto) que una persona debe haber aceptado. `POST /auth/register` rechaza (`400 consents_required`, `data.missing`) un cuerpo al que le falte uno o traiga una versión vieja; `GET /me/context` lista en `consents_missing` lo que una cuenta aún debe aceptar; `GET /app/capabilities` muestra la lista como `required_consents`. Cada `type` debe estar en `CONSENT_TYPES`, sin repetir, y `version` es un texto no vacío de hasta 50 caracteres; una lista mala detiene el arranque y `config check` la nombra. Avisa al arrancar si `billing` está activo y la lista está vacía (vendes sin términos aceptados). Sube una `version` para que todos acepten de nuevo el texto nuevo. Este repositorio pone `terms` y `privacy` en `2026-01`. Ver [Privacidad](modules/privacy.md). |

### QUEUE

La cola durable de trabajos («jobs») (tabla `jobs`). Mira [Cola y trabajos](modules/queue-and-jobs.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `QUEUE.CONCURRENCY` | número | `2` (máx. `50`) | live | — | Trabajos que un proceso ejecuta al mismo tiempo. |
| `QUEUE.POLL_INTERVAL_MS` | número | `1000` (mín. `50`) | live | — | Cada cuánto un «worker» libre busca trabajos. |
| `QUEUE.LEASE_SECONDS` | número | `60` (mín. `5`) | live | — | Un trabajo tomado pertenece a su «worker» este tiempo («lease», reserva con tiempo límite; se extiende mientras corre). Un «worker» que murió lo pierde. |
| `QUEUE.MAX_ATTEMPTS` | número | `5` | live | — | Intentos de un trabajo que no dice otra cosa; después queda en estado `dead`. |
| `QUEUE.BACKOFF_BASE_MS` | número | `2000` | live | — | Espera antes del segundo intento; se duplica en cada intento, con un poco de variación al azar («jitter»). |
| `QUEUE.BACKOFF_MAX_MS` | número | `3600000` | live | — | La espera más larga entre intentos. |
| `QUEUE.RETENTION_DAYS` | número | `7` | live | — | Los trabajos terminados se borran después de este tiempo (`0` = conservar). |
| `QUEUE.DEAD_RETENTION_DAYS` | número | `30` | live | — | Los trabajos en estado `dead` se borran después de este tiempo (`0` = conservar). |

### WEBHOOKS

Webhooks de salida. Mira [Webhooks](modules/webhooks.md). El módulo `webhooks` está apagado por defecto.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `WEBHOOKS.EVENTS` | lista de textos | `payment.succeeded`, `payment.failed`, `payment.refunded`, `subscription.activated`, `subscription.renewed`, `subscription.past_due`, `subscription.canceled`, `subscription.expired`, `organization.member_added`, `organization.member_removed`, `organization.invitation_accepted`, `import.finished`, `import.failed`, `ai_run.waiting_approval`, `ai_run.finished`, `schedule.finished`, `schedule.failed`, `customer_chat.message_left` | live | — | Eventos del bus de eventos que se ofrecen como webhooks (el catálogo, `GET /webhooks/events`). Un evento de la aplicación se declara con `declareWebhookEvent` y se lista aquí. |
| `WEBHOOKS.ENCRYPTION_KEY` | texto (secreto) | `""` | live | `TENSHI_WEBHOOKS_ENCRYPTION_KEY` | Cifra los secretos de los endpoints. Obligatoria en producción cuando el módulo está encendido. |
| `WEBHOOKS.TIMEOUT_MS` | número | `10000` | live | — | Lo máximo que puede tardar una entrega. |
| `WEBHOOKS.MAX_ATTEMPTS` | número | `6` | live | — | Intentos de una entrega (por la cola, con «backoff»). |
| `WEBHOOKS.MAX_RESPONSE_BYTES` | número | `2048` | live | — | Bytes de la respuesta que se guardan en `webhook_deliveries`. |
| `WEBHOOKS.BLOCK_PRIVATE_NETWORKS` | `"auto"` o booleano | `"auto"` | live | — | Protección contra SSRF: se rechazan las direcciones privadas, de loopback y de enlace local (`auto` = solo en producción). |
| `WEBHOOKS.ALLOWED_HOSTS` | lista de textos | `[]` | live | — | Nombres de host o IPs permitidos aunque sean privados (en minúsculas). |
| `WEBHOOKS.RETENTION_DAYS` | número | `30` | live | — | Las entregas más viejas que esto se borran cada día (`0` = conservar). |
| `WEBHOOKS.MAX_ENDPOINTS_PER_USER` | número | `10` | live | — | Destinos que una persona puede registrar sin empresas (y la plataforma, para el super admin). |
| `WEBHOOKS.MAX_ENDPOINTS_PER_ORGANIZATION` | número | `10` | live | — | Destinos de una empresa, todos sus administradores juntos. |
| `WEBHOOKS.PAUSE_AFTER_FAILURES` | número | `20` | live | — | Entregas fallidas seguidas antes de que un destino se pause solo y sus administradores reciban un aviso (`0` = nunca). |
| `WEBHOOKS.BY_PLAN` | booleano | `true` | live | — | Con la facturación encendida, solo los planes cuyas funciones incluyen `webhooks` pueden usarlos (lo decide el super admin en el plan); `false` = todos pueden. Los destinos de la plataforma nunca se limitan. |

### MCP

El Model Context Protocol (módulo `mcp`, apagado por defecto): Tenshi como servidor MCP de las herramientas que los módulos
declaran (en `POST /mcp` con un token MCP), y como cliente MCP de los servidores externos de una lista de permitidos
(`/mcp/servers`). Mira [MCP: servidor y cliente](modules/mcp.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `MCP.ENCRYPTION_KEY` | texto (secreto) | `""` | live | `TENSHI_MCP_ENCRYPTION_KEY` | Cifra las credenciales de los servidores MCP externos (vacía = un servidor no puede tener credenciales). |
| `MCP.SERVER.PUBLIC_URL` | texto | `""` | live | — | La dirección que usan los clientes MCP para llegar a `POST /mcp` (`https://api.example.com/mcp`), la que muestra la pantalla "Conecta tu IA". Solo una dirección `http(s)` completa sin usuario ni contraseña; cualquier otra cosa cuenta como vacía. Vacía: la web muestra la dirección de la API que conoce. |
| `MCP.SERVER.RATE_LIMIT.ENABLED` | booleano | `true` | live | — | Límite de las peticiones de una persona a `POST /mcp`, además de `SERVER.RATE_LIMIT`. |
| `MCP.SERVER.RATE_LIMIT.MAX_REQUESTS` | número | `60` | live | — | Peticiones dentro de la ventana. |
| `MCP.SERVER.RATE_LIMIT.WINDOW_SECONDS` | número | `60` | live | — | Ventana en segundos. |
| `MCP.SERVER.TOKEN_DAYS` | entero (máx. `3650`) | `90` | live | — | Los días que vive un token MCP: el valor por defecto y el máximo que una persona puede pedir. |
| `MCP.SERVER.MAX_TOKENS_PER_USER` | entero | `10` | live | — | Tokens MCP que funcionan al mismo tiempo por persona. |
| `MCP.SERVER.TIMEOUT_MS` | número | `120000` | live | — | Lo máximo que puede tardar una herramienta (una ruta de la aplicación). |
| `MCP.SERVER.MAX_RESULT_CHARS` | entero | `100000` | live | — | El texto más largo del resultado de una herramienta (el resto se corta). |
| `MCP.CLIENT.TIMEOUT_MS` | número | `15000` | live | — | Lo máximo que puede tardar una llamada a un servidor externo (un servidor puede decir menos). |
| `MCP.CLIENT.MAX_RESPONSE_BYTES` | entero | `1000000` | live | — | Bytes que se leen de la respuesta de un servidor externo (una más grande es un error). |
| `MCP.CLIENT.MAX_RESULT_CHARS` | entero | `8000` | live | — | El texto más largo del resultado de una herramienta externa que se entrega al modelo. |
| `MCP.CLIENT.BLOCK_PRIVATE_NETWORKS` | `"auto"` o booleano | `"auto"` | live | — | Protección contra SSRF de los servidores externos, igual que los webhooks (`auto` = solo en producción). |
| `MCP.CLIENT.ALLOWED_HOSTS` | lista de textos | `[]` | live | — | Nombres de host o IPs de servidores externos permitidos aunque sean privados (en minúsculas). |

### FEATURE_FLAGS

Una entrada por «feature flag» (interruptor de función); el nombre lo eliges tú. Un «flag» escrito como `true` o `false` en lugar de un objeto significa
`ENABLED` para todos o para nadie. Ejemplo:

```json
"FEATURE_FLAGS": {
  "new_dashboard": { "ENABLED": true, "ROLES": [], "USERS": [], "PERCENTAGE": 50, "DESCRIPTION": "Half of the users see it" },
  "beta_reports": { "ENABLED": false },
  "branding": { "ENABLED": true, "PERCENTAGE": 0, "DESCRIPTION": "Only for the plans that include it" }
}
```

`branding` es una función de los planes de ejemplo Pro y Agency: con `PERCENTAGE: 0` solo la reciben los planes que la incluyen, y `ENABLED: false` la apaga para todos los planes a la vez (un interruptor de emergencia).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `FEATURE_FLAGS.<name>.ENABLED` | booleano | `false` | live | — | Interruptor general: `false` = apagado para todos, incluidos los planes. |
| `FEATURE_FLAGS.<name>.ROLES` | lista de textos | `[]` | live | — | Códigos de rol que siempre lo reciben. |
| `FEATURE_FLAGS.<name>.USERS` | lista de textos | `[]` | live | — | Ids de personas que siempre lo reciben. |
| `FEATURE_FLAGS.<name>.PERCENTAGE` | número 0-100 o null | `null` (= todos) | live | — | Porción del resto de las personas que lo reciben (la misma persona siempre recibe la misma respuesta). Los valores fuera de 0-100 se recortan. |
| `FEATURE_FLAGS.<name>.NAME` | texto u objeto | `""` | live | — | Cómo la llama la pantalla **Funciones por etapas**: un texto, o uno por idioma (`{ "en": "New dashboard", "es": "Tablero nuevo" }`). Sin él, la clave leída como palabras. |
| `FEATURE_FLAGS.<name>.DESCRIPTION` | texto u objeto | `""` | live | — | Para qué sirve el «flag», en una línea: un texto, o uno por idioma. |

Mira [Plataforma: config, flags, UDC, health, preferencias](modules/platform.md).

### PREFERENCES

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `PREFERENCES.LANGUAGES` | lista de textos | `["en", "es", "pt-BR", "zh-CN", "ja"]` | live | — | Los idiomas activos: los que una persona puede elegir y en los que el sistema le escribe. Un código para el que Tenshi no tiene textos detiene el arranque y dice cuál escribir. Una lista vacía deja solo el idioma por defecto. Cómo elegirlos y cómo agregar uno: [Idiomas](modules/i18n.md). |
| `PREFERENCES.THEMES` | lista de textos | `["system", "light", "dark"]` | live | — | Valores de la preferencia `theme` (el primero es el valor por defecto). Una lista vacía se convierte en `["system"]`. |

### UDC

Las listas simples del módulo `udc` (tabla `units_dynamic_central`). Mira
[Plataforma](modules/platform.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `UDC.TYPES` | lista de textos | `[]` | live | — | Tipos que tu aplicación agrega a los que declaran sus módulos. Una fila de lista debe tener uno de ellos, o ningún tipo. Un nombre debe empezar con una letra y tener solo letras, dígitos y `_` (hasta 100); los otros nombres se descartan. |
| `UDC.CACHE_SECONDS` | número | `300` (`0` permitido) | live | — | Segundos que las listas (`GET /udc/get_all`) se guardan en la caché. `0` = cada petición lee la base de datos. |

### PLANS

Las **políticas** de facturación. Los planes, precios, límites, funciones y créditos **no** están en el archivo: viven
en la base de datos (tablas `plans`, `plan_prices`...) y los administras con las rutas de administración `/plan` y
`/plan_price`. Mira [Facturación: planes, suscripciones, cupones](modules/billing.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `PLANS.GRACE_DAYS` | número | `3` (`0` permitido) | live | — | Días que una suscripción sigue siendo usable en `past_due` antes de expirar. Se cuentan desde el día en que el periodo terminó sin pago (`past_due_since`). Los dos tipos de renovación la usan: un cobro que falló (los reintentos de `PLANS.RETRY_DAYS` corren dentro de ella) y un plan que se paga a mano y no se pagó (el dueño todavía puede pagar con `POST /me/subscription/renew`). `GET /me/subscription` muestra el día como `grace_ends_at`. |
| `PLANS.RENEWAL_NOTICE_DAYS` | número | `7` (`0` permitido) | live | — | Días antes del fin de un periodo en que se le avisa que pague al dueño que **paga cada periodo a mano** (una notificación y un correo con el botón «Pagar ahora»), y un recordatorio el último día. Cada uno sale una sola vez por fin de periodo. Nunca se envía a una suscripción que se renueva sola (un método guardado que Tenshi cobra, o una suscripción del proveedor). `0` = sin aviso (el plan igual pasa a `past_due` si no se paga). `GET /me/subscription` muestra el momento como `renewal_notice_at`. Ver [Facturación](modules/billing.md#33-las-renovaciones-quién-cobra-y-cómo-lo-sabe-el-dueño). |
| `PLANS.AUTO_RENEWAL_NOTICE_DAYS` | número | `15` (`0` permitido) | live | — | Días antes de que termine un periodo de **6 meses o más que se cobra solo** (una tarjeta guardada hace un año es el cobro que la gente disputa) en que se le avisa al dueño qué se le cobrará y cuándo (el aviso `SUBSCRIPTION_RENEWS_SOON`). Una vez por periodo, y ninguno cuando no hay nada que cobrar. Un plan mensual no recibe ninguno: basta su recibo. Las redes de tarjetas piden este recordatorio antes de una renovación larga (Mastercard: entre 7 y 30 días antes, para planes de 6 meses o más). Las fuentes no coinciden en la ventana exacta, así que revisa la regla vigente de tu proveedor. `0` = sin aviso: solo cuando tu proveedor ya lo manda. |
| `PLANS.CACHE_CHECK_SECONDS` | número | `1` (`0` permitido) | live | — | Cada cuánto un proceso compara la marca `plans` para refrescar su caché de planes. |
| `PLANS.DOWNGRADE_AT_PERIOD_END` | booleano | `true` | live | — | `true` = un cambio a un plan más barato espera al final del período. `false` = al instante, con un crédito. |
| `PLANS.EXPIRY_NOTICE_DAYS` | número | `7` (`0` permitido) | live | — | Días antes de que termine una suscripción **pagada por adelantado** (`prepaid`) en que se le avisa a su dueño, una vez, que no se renueva sola (el aviso `SUBSCRIPTION_ENDS_SOON`, evento `subscription.expiring`). `0` = sin aviso. |
| `PLANS.TIMEZONE` | texto (IANA) | `"UTC"` | live | — | El reloj de las fechas que leen las personas, también sin billing: los correos y los recibos las escriben con él, y `GET /app/capabilities` lo dice en `timezone` (y en `billing.timezone`) para que la web también. Es además el del calendario de facturación: fines de mes y 29 de febrero. Un nombre desconocido se convierte en `UTC`. |
| `PLANS.RETRY_DAYS` | lista de números | `[1, 2]` | live | — | Días después de que falló el cobro de una renovación (`past_due_since`) en que se vuelve a cobrar el método guardado. Solo cuentan los días menores que `PLANS.GRACE_DAYS`. `[]` = sin reintentos. |
| `PLANS.TRIAL_NOTICE_DAYS` | número | `3` (`0` permitido) | live | — | Días antes de que termine una prueba gratis en que se le avisa al dueño (una vez). `0` = sin aviso. |
| `PLANS.TRIAL_PER_OWNER_ACCOUNT` | booleano | `true` | live | — | Una prueba gratis por cuenta dueña, no por empresa: crear más empresas nunca da más pruebas (un índice único en `billing_trials.owner_account_id` decide las peticiones simultáneas). `false` = una por empresa, como antes. |
| `PLANS.TRIAL_PAYMENT_METHOD` | `"end"` o `"start"` | `"end"` | live | — | Cuándo se pide la tarjeta de una prueba gratis. `"end"`: la prueba empieza sin método de pago y el dueño agrega uno antes de que termine (si termina sin uno la suscripción pasa a `past_due`, no se cobra nada). `"start"`: el checkout guarda un método de pago **sin cobrar** y la prueba empieza cuando queda guardado; al final se cobra el método guardado (un rechazo da `past_due`). El modo se guarda en cada prueba, así que cambiarlo nunca cambia una prueba que ya empezó. `"start"` necesita un proveedor que pueda guardar un método (`fake`, `stripe`, `tilopay`, y `paypal` con `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL = "automatic"`). `GET /app/capabilities` lo muestra como `billing.trial_payment_method`. Mira [Facturación](modules/billing.md#32-la-prueba-la-tarjeta-al-inicio-o-al-final). |
| `PLANS.MAINTENANCE_INTERVAL_MINUTES` | número | `60` | live | — | Cada cuánto corre el job `tenshi:subscriptions`: renovaciones, reintentos, `past_due`, vencimiento, cancelar al fin del período, bajadas programadas y avisos. Permitido: 1, 2, 3, 5, 10, 15, 20, 30 minutos o 60, 120, 180, 240, 360, 480, 720, 1440; otro número se redondea hacia abajo. **Live:** una recarga en caliente reemplaza la tarea del planificador, sin reiniciar (`JOBS.ENABLED` y `JOBS.TIMEZONE` sí lo piden). Toda acción es por fecha de vencimiento, así que un intervalo más largo solo la retrasa. |
| `PLANS.INTENT_TTL_DAYS` | número | `7` | live | — | Días que se recuerda el plan que una persona eligió antes de pagar (`plan_intent`). Pasado ese tiempo `GET /me/context` responde `plan_intent: null` y la fila se borra. Mínimo 1. Ver [Facturación](modules/billing.md). |
| `PLANS.MIN_PRORATED_CHARGE` | objeto: moneda → unidades menores | `{ "DEFAULT": 50 }` | live | — | El cobro proporcional más pequeño que vale la pena hacer. Cuando agregar asientos o subir de plan cobraría menos que esto, no se cobra nada y el cambio se aplica al instante, porque los proveedores de pago rechazan montos muy pequeños. `DEFAULT` es para las monedas que no están en la lista: 50 = 0.50 USD, 0.50 EUR, 50 JPY. Las que tienen un [mínimo de Stripe](https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts) más alto ya vienen puestas: AED 200, CZK 1500, DKK 250, HKD 400, HUF 17500, MXN 1000, MYR 200, NOK 300, PLN 200, RON 200, SEK 300, THB 1000. Vienen puestas dos más que Stripe **no** publica: CRC 30000 (₡300) y COP 200000 ($2.000), cerca de 0.50 USD cada una, elegidas para Tenshi el 2026-12-09 porque 50 unidades menores de ellas no valen casi nada. Escribe aquí solo lo que quieras cambiar, por ejemplo `{ "DEFAULT": 50, "CRC": 50000 }`. Si Stripe te paga en otra moneda, su mínimo es el de **tu** moneda después de la conversión. `0` = se hace todo cobro. Ver [Facturación](modules/billing.md#312-cobro-por-asiento). |

`PLANS.CATALOG` y `PLANS.DEFAULT_PLAN` **ya no se leen**. Si un archivo viejo todavía los tiene y la
tabla `plans` está vacía, el arranque los importa una sola vez e imprime una advertencia para que los quites; después se
ignoran. Crea los planes con las rutas de administración.

### CREDITS

Los créditos de la IA (módulo `credits`, que necesita `billing`). Los paquetes, sus precios y las tarifas de los
modelos están en la base de datos (`credit_packs`, `ai_credit_rates`). Mira [Créditos de IA](modules/credits.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `CREDITS.ROLLOVER` | booleano | `false` | live | — | `false` = los créditos de un período del plan expiran cuando el período termina. `true` = se acumulan. |
| `CREDITS.RESERVATION_MINUTES` | número | `15` | live | — | Minutos que una llamada de IA puede mantener su reserva; después un trabajo («job») la libera (una llamada que nunca terminó). |
| `CREDITS.EXPIRING_SOON_DAYS` | número | `7` (`0` permitido) | live | — | `GET /me/credits` lista los créditos que expiran dentro de estos días. |
| `CREDITS.EXPIRY_NOTICE_DAYS` | número | `30` (`0` permitido) | live | — | Días antes de que venzan los créditos **comprados** en que se le avisa a su dueño (el aviso `CREDITS_EXPIRING`, evento `credits.expiring`), una vez por paquete. De un paquete que dura poco se avisa en el último tercio de su vida, nunca el día en que se compra. `0` = nunca. |
| `CREDITS.LOW_NOTICE_PERCENT` | número 0–99 | `80` | live | — | El porcentaje de los créditos que tiene que estar usado para el aviso «quedan pocos créditos» (`CREDITS_LOW`, evento `credits.low`), una vez hasta que vuelva a haber suficientes; `GET /me/credits` responde `low` con la misma regla. `0` = nunca. |
| `CREDITS.PACK_EXPIRY_MONTHS` | número 0–120 | `12` | live | — | Los meses que duran los créditos de un paquete después de su pago; `0` = nunca vencen. Se usan primero los que vencen antes. |
| `CREDITS.AUTO_TOP_UP.ENABLED` | booleano | `true` | live | — | Los clientes pueden elegir comprar un paquete solos cuando les quedan pocos créditos (`PUT /me/credits/auto-pay`, modo `top_up`). Prepago: sin riesgo. `false` lo esconde para todos. |
| `CREDITS.AUTO_TOP_UP.MAX_PER_MONTH` | número 1–100 | `10` | live | — | El máximo de compras al mes que puede elegir un cliente. |
| `CREDITS.OVERAGE.ENABLED` | booleano | `false` | live | — | Los clientes de planes con `credits_overage` pueden usar créditos y pagarlos después, cobrados por tramos y al terminar el mes. Una tarjeta puede fallar: lo más que se puede perder se muestra antes de encenderlo. Ver [créditos](modules/credits.md). |
| `CREDITS.CAPS.ENABLED` | booleano | `true` | live | — | Los dueños pueden poner topes mensuales a sus créditos (toda la cuenta, cada persona de un rol, una excepción por persona: `PUT /me/credits/caps`) y cada reserva los revisa. `false`: no se revisa ningún tope ni se puede poner (`409 caps_unavailable`). Ver [créditos](modules/credits.md). |
| `CREDITS.TRIAL_AI_BUDGET_USD` | número | `0` | live | — | Los dólares estadounidenses de IA de pago que puede costar una prueba gratis. Una prueba recibe los créditos de su plan mientras todos los modelos cuestan cero; con modelos de pago, solo lo que paga este presupuesto. Ver [créditos](modules/credits.md). |

La clave `AI.CREDITS.PAUSE_AT_PERCENT` está en la sección [AI](#ai).

### CACHE

La caché de Tenshi (módulo `cache`, encendido por defecto). Redis nunca es obligatorio: el paquete `ioredis` solo se
carga cuando `CACHE.DRIVER` es `"redis"`. Mira [Caché](modules/cache.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `CACHE.DRIVER` | `"memory"` o `"redis"` | `"memory"` | restart | — | `memory` = la memoria de cada proceso. `redis` = una memoria compartida por todos los procesos (necesita `ioredis` y `CACHE.REDIS.URL`). |
| `CACHE.PREFIX` | texto (`A-Z a-z 0-9 _ . -`, hasta 40) | `"tenshi"` | restart | — | Nombre de la aplicación en las llaves, para que dos aplicaciones en un mismo Redis nunca se mezclen. Un nombre inválido se convierte en `tenshi`. |
| `CACHE.DEFAULT_TTL_SECONDS` | número | `300` (`0` permitido) | live | — | Segundos que vive una entrada cuando el código no dice otra cosa. `0` = nunca expira. |
| `CACHE.MAX_KEYS` | entero | `10000` (`0` permitido) | restart | — | Máximo de entradas que guarda el driver de memoria. `0` = sin límite. Cuando se llena, salen las más viejas. |
| `CACHE.STAMP_CHECK_SECONDS` | número | `1` (`0` permitido) | live | — | Cada cuánto un proceso compara las marcas de sus espacios de nombres para vaciarlos cuando otro proceso los invalidó. |
| `CACHE.REDIS.URL` | texto (secreto) | `""` | restart | `TENSHI_REDIS_URL` | `redis://[user:password@]host:port[/db]`. Puede tener una contraseña: defínela con la variable, no en el archivo. |
| `CACHE.HTTP.RULES` | lista | `[]` | live | — | `ETag` y `Cache-Control` por ruta. Sin reglas = las rutas responden como antes. Mira la tabla de abajo. |

Una regla de `CACHE.HTTP.RULES` (`tenshi/middlewares/HttpCacheMiddleware.ts`). Una regla sin un `PATH` que
empiece con `/` se descarta.

| Clave de una regla | Tipo | Por defecto | Qué hace |
|--------------------|------|-------------|----------|
| `PATH` | texto | `obligatorio` | Una ruta exacta (`"/plans"`) o un prefijo que termina en `/*` (`"/udc/*"`). |
| `METHODS` | lista de textos | `["GET", "HEAD"]` | Métodos a los que se aplica. Solo se permiten `GET` y `HEAD`. |
| `MAX_AGE_SECONDS` | número | `0` | Segundos que un navegador o proxy puede reutilizar la respuesta. `0` = preguntar siempre, con el ETag. |
| `SCOPE` | `"public"` o `"private"` | `"private"` | `public` = cualquier caché puede guardarla (nunca para una petición con un JWT o una API key). `private` = solo el navegador de la persona. |
| `ETAG` | booleano | `true` | Responde 304 a una petición cuyo `If-None-Match` es el ETag de la respuesta. |

El archivo de desarrollo no tiene una sección `CACHE`: se aplican los valores por defecto.

### UPLOADS

Archivos grandes (módulo `uploads`, encendido por defecto): subidas que se pueden reanudar (tus), descargas firmadas, importaciones de CSV y extracción
de texto. Necesita `document` y `queue`. El límite de tamaño de un archivo **por plan** no está aquí: es el límite de plan
`uploads.max_file_mb` en la base de datos. Mira [Subidas (tus), archivos e importaciones](modules/uploads.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `UPLOADS.CHUNK_SIZE_MB` | número | `8` | live | — | MB de cada parte que envía un cliente. Con `FILE_STORAGE.PROVIDER: "s3"` debe ser 5 o más (la regla multipart de S3). |
| `UPLOADS.RESUMABLE_THRESHOLD_MB` | número | `10` (`0` permitido) | live | — | Desde este tamaño un cliente debería usar la subida que se puede reanudar; por debajo, la subida normal. `GET /uploads/settings` se lo dice al cliente. |
| `UPLOADS.DEFAULT_MAX_FILE_MB` | número | `1024` | live | — | El archivo más grande de un dueño cuyo plan no tiene el límite `uploads.max_file_mb` (también cuando la facturación está apagada). |
| `UPLOADS.EXPIRATION_HOURS` | número | `24` | live | — | Horas que una subida puede quedar sin terminar antes de que el trabajo de limpieza la marque como expirada y borre sus piezas. |
| `UPLOADS.SIGNED_URL_MINUTES` | número | `15` | live | — | Minutos que funciona una dirección de descarga firmada. |
| `UPLOADS.SIGNING_SECRET` | texto (secreto) | `""` (= derivado de `JWT.MAIN_TOKEN.SECRET_KEY`) | live | `TENSHI_UPLOADS_SIGNING_SECRET` | Secreto de las direcciones firmadas del almacenamiento local. |
| `UPLOADS.IMPORT_BATCH_SIZE` | entero | `500` | live | — | Filas de una importación de CSV que se guardan en una transacción. |
| `UPLOADS.IMPORT_MAX_ERRORS` | entero | `500` (`0` permitido) | live | — | Errores de fila que una importación guarda en su reporte (la cuenta de filas fallidas siempre es exacta). |
| `UPLOADS.IMPORT_PREVIEW_ROWS` | entero | `1000` (de 1 a 100000) | live | — | Filas que la vista previa de una importación lee y revisa antes de guardar nada (`POST /imports/preview`): la persona ve las filas que fallarían y por qué. Un archivo más grande lo revisa completo la importación misma. |
| `UPLOADS.EXTRACT_MAX_MB` | número | `50` | live | — | El PDF o DOCX más grande del que se extrae el texto (el archivo se lee entero en memoria). |
| `UPLOADS.EXTRACT_MAX_CHARS` | entero | `2000000` | live | — | Caracteres de texto que se conservan por extracción. |

### NOTIFICATIONS

Los tipos que puede tener una notificación y el límite del botón «enviarme una de prueba» de las pantallas de notificaciones.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `NOTIFICATIONS.TYPES` | lista de textos | `["GENERAL", "SYSTEM", "SECURITY", "BILLING"]` | live | — | Los valores que acepta `type` al crear o editar una notificación (si no, `400` con `data.reason: "invalid_type"`). Cada nombre va en MAYÚSCULAS con `_` (hasta 40 caracteres); `config check` avisa de una lista vacía o de un nombre malo. La lista también está en el documento OpenAPI (`enum`) y en `GET /app/capabilities` (`notifications.types`). |
| `NOTIFICATIONS.TEST_RATE_LIMIT` | `{ ENABLED, MAX_REQUESTS, WINDOW_SECONDS }` | `{ true, 5, 60 }` | live | — | Límite por usuario de `POST /notification/send_test`. |
| `NOTIFICATIONS.WELCOME_ENABLED` | boolean | `true` | live | `TENSHI__NOTIFICATIONS__WELCOME_ENABLED` | `false` = los usuarios nuevos no reciben la notificación `WELCOME`. |
| `NOTIFICATIONS.BILLING_UPDATES_ENABLED` | boolean | `true` | live | `TENSHI__NOTIFICATIONS__BILLING_UPDATES_ENABLED` | Los avisos de la vida de un plan, en la app y por correo a quienes pagan: el plan está activo, cambió, se canceló, se reactivó o terminó, y un reembolso ([billing 3.11](modules/billing.md#311-planes-de-cortesía-y-los-correos-de-cobro)). `false` cuando el proveedor de pagos ya manda sus propios correos al cliente (Stripe Billing puede), para que nadie reciba dos. No cambia los recibos, los recordatorios antes de una fecha, los avisos de pago fallido ni la respuesta a una transferencia. La lista completa: [qué avisos manda tu SaaS](modules/notifications-and-email.md#qué-avisos-manda-tu-saas). |

### OPENAPI

El contrato de la API (módulo `openapi`, encendido por defecto): `GET /openapi.json` y la Swagger UI en
`GET /docs`. Con `SERVER.IS_DEBUGGING` encendido (desarrollo) ambos están abiertos y el documento se construye a partir de las
rutas. En producción el documento **nunca se construye mientras la aplicación corre**: Tenshi sirve el archivo que crea
`npm run openapi`, y solo cuando `PRODUCTION` lo permite. La Swagger UI es solo para desarrollo. Mira
[OpenAPI, Postman y el cliente TypeScript](modules/openapi-and-generator.md).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `OPENAPI.PRODUCTION` | `"off"` o `"protected"` | `"off"` | live | — | Lo que hace `GET /openapi.json` mientras `SERVER.IS_DEBUGGING` está apagado. `off` = 404. `protected` = necesita un JWT, la API key y el permiso `openapi.read`. |
| `OPENAPI.FILE` | texto (ruta) | `"openapi.json"` | live | — | El documento que escribió `npm run openapi`, que sirve producción (una ruta desde la carpeta de la aplicación). El servidor MCP también lo lee. |
| `OPENAPI.TITLE` | texto | `""` (= `<COMPANY.NAME> API`) | live | — | Título del documento. |
| `OPENAPI.VERSION` | texto | `"1.0.0"` | live | — | Versión de la API en el documento. |
| `OPENAPI.DESCRIPTION` | texto | `""` | live | — | Descripción del documento. |

### PAYMENTS

Mira [Pagos y conciliación](modules/payments.md). El módulo `payments` está apagado por defecto y necesita
`billing` y `queue`. Todas las claves de los proveedores son secretos, salvo `CLIENT_ID`, `PUBLISHABLE_KEY`, `MODE` y las URLs.
Los nombres de los proveedores van en mayúsculas (`stripe` se convierte en `STRIPE`).

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `PAYMENTS.CURRENCY` | texto (ISO 4217) | `"USD"` | live | — | La única moneda del proyecto (en mayúsculas): cada precio de un plan, paquete de créditos y cupón con monto está en ella, y la web la muestra. Lo vendido antes de un cambio conserva su moneda. Ver [Una sola moneda para todo el proyecto](modules/billing.md#317-una-sola-moneda-para-todo-el-proyecto). |
| `PAYMENTS.DEFAULT_PROVIDER` | texto | `""` | live | — | Proveedor que se usa cuando una petición no nombra ninguno (`fake`, `stripe`, `paypal`, `tilopay`, `manual`; en minúsculas). |
| `PAYMENTS.RETURN_URL` | texto (URL) | `""` | live | — | Página de tu front end a la que un checkout alojado devuelve al cliente (se agrega `?payment=<reference>`). https en producción. El valor de `tenshi-config.json` es `http://localhost:3001/billing/return`, la ruta de Tenshi Frontend en desarrollo. |
| `PAYMENTS.CANCEL_URL` | texto (URL) | `""` | live | — | Página para un checkout cancelado (`tenshi-config.json` trae `http://localhost:3001/billing/plans?canceled=1`: la página de planes de Tenshi Frontend, que muestra el aviso). |
| `PAYMENTS.METHODS_RETURN_URL` | texto (URL) | `""` | live | — | Página de tu front end a la que la página de un proveedor (Tilopay, el proveedor fake) devuelve a la persona después de guardar un método de pago (se agrega `?added=<id>`; la web luego llama a `POST /me/payment_methods/{id}/confirm`). Vacío = el origen de `PAYMENTS.RETURN_URL` + `/billing/payment-methods`. El dominio propio de una empresa reemplaza su host cuando la petición manda `return_host`. https en producción. |
| `PAYMENTS.TIMEOUT_MS` | número | `15000` | live | — | Lo máximo que puede tardar una llamada a un proveedor. |
| `PAYMENTS.RECONCILE_AFTER_MINUTES` | número | `30` | live | — | Los pagos pendientes más viejos que esto se consultan a su proveedor con el trabajo de conciliación. |
| `PAYMENTS.PENDING_EXPIRE_HOURS` | número | `72` | live | — | Los pagos pendientes más viejos que esto se cancelan (los manuales con un comprobante se conservan). |
| `PAYMENTS.PROOF_MAX_MB` | número | `5` | live | — | El comprobante más grande de un pago manual. La web lo lee de `GET /app/capabilities` (`billing.proof_max_bytes`, en bytes, y `billing.proof_types`): nunca guarda su propia copia. |
| `PAYMENTS.RECEIPTS.EMAIL` | booleano | `true` | live | — | Envía `paymentReceiptEmail` con el recibo en PDF a quien pagó (y al correo de facturación del dueño, cuando es otra dirección) después de cada pago exitoso. `false` = sin correo; el recibo igual se emite y se puede descargar. Un correo que falla nunca hace fallar el pago. |
| `PAYMENTS.RECEIPTS.PREFIX` | texto | `"R-"` | live | — | Inicio del número del recibo: `<PREFIJO><AÑO>-<6 dígitos>` (`R-2026-000123`). La cuenta empieza de nuevo cada año y por cada prefijo; los números ya emitidos nunca cambian. |
| `PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME` | texto | `""` | live | — | Quién vende, como lo muestran los recibos. Vacío = el recibo no tiene bloque de vendedor (llénalo antes de cobrar de verdad). |
| `PAYMENTS.RECEIPTS.SELLER.TAX_ID` | texto | `""` | live | — | Identificación fiscal del vendedor (cédula jurídica, RUC, NIT, NIF...). |
| `PAYMENTS.RECEIPTS.SELLER.ADDRESS` | texto | `""` | live | — | Dirección del vendedor; usa un salto de línea (`\n`) para más de una línea. |
| `PAYMENTS.RECEIPTS.SELLER.EMAIL` | texto | `""` | live | — | Correo de contacto impreso en el recibo. |
| `PAYMENTS.RECEIPTS.SELLER.LOGO_PATH` | texto (ruta) | `""` | live | — | Un archivo PNG o JPEG que se dibuja arriba del PDF. Vacío, inexistente o ilegible = sin logo. |
| `PAYMENTS.RECEIPTS.FONTS` | objeto (idioma → ruta) | `{}` | live | — | El archivo `.ttf` u `.otf` que imprime el PDF del recibo de un idioma, relativo a la carpeta del proyecto: `{ "zh-CN": "fonts/NotoSansSC-Regular.ttf", "ja": "fonts/NotoSansJP-Regular.ttf" }`. Solo el chino y el japonés necesitan uno; sin él su PDF sale en el idioma por defecto (el correo no cambia) y el log lo dice una vez. Dónde conseguirlas: [Idiomas](modules/i18n.md#el-pdf-del-recibo-en-chino-y-japonés). |
| `PAYMENTS.ALLOW_TEST_MODE` | booleano | `false` | live | — | `true` = las llaves de prueba (Stripe `sk_test_`, PayPal sandbox) solo imprimen una advertencia en producción. |
| `PAYMENTS.WEBHOOK_RATE_LIMIT.ENABLED` | booleano | `true` | live | — | Límite de `POST /payments/webhooks/:provider` por IP. |
| `PAYMENTS.WEBHOOK_RATE_LIMIT.MAX_REQUESTS` | número | `120` | live | — | Peticiones dentro de la ventana. |
| `PAYMENTS.WEBHOOK_RATE_LIMIT.WINDOW_SECONDS` | número | `60` | live | — | Ventana en segundos. |
| `PAYMENTS.PROVIDERS.FAKE.ENABLED` | booleano | `false` | live | — | El proveedor falso: no cobra nada y tiene los cuatro flujos. Solo para desarrollo y pruebas (se rechaza en producción). |
| `PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET` | texto (secreto) | — | live | `TENSHI_PAYMENTS_FAKE_WEBHOOK_SECRET` | Firma sus webhooks (`Fake-Signature`). |
| `PAYMENTS.PROVIDERS.FAKE.CHECKOUT_URL` | texto (URL) | `""` | live | — | Dirección de las páginas de su checkout de prueba. Vacío = las páginas que sirve este mismo backend (`COMPANY.BACKEND_HOST` + `/payments/fake/checkout`, con `/embedded` y `/3ds`). Ponla solo para mandar al cliente a una página tuya. |
| `PAYMENTS.PROVIDERS.STRIPE.ENABLED` | booleano | `false` | live | — | Stripe: directo (con 3-D Secure), Checkout (redirección) y Payment Element (incrustado). |
| `PAYMENTS.PROVIDERS.STRIPE.SECRET_KEY` | texto (secreto) | — | live | `TENSHI_PAYMENTS_STRIPE_SECRET_KEY` | Llave secreta de tu cuenta. |
| `PAYMENTS.PROVIDERS.STRIPE.PUBLISHABLE_KEY` | texto | `""` | live | `TENSHI_PAYMENTS_STRIPE_PUBLISHABLE_KEY` | Llave publicable, que se envía al front end en el flujo incrustado. |
| `PAYMENTS.PROVIDERS.STRIPE.WEBHOOK_SECRET` | texto (secreto) | — | live | `TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET` | Secreto de firma del endpoint de tu webhook (`whsec_...`). |
| `PAYMENTS.PROVIDERS.STRIPE.API_URL` | texto (URL) | `"https://api.stripe.com"` | live | — | Dirección de la API (las pruebas la apuntan a un doble). |
| `PAYMENTS.PROVIDERS.STRIPE.API_VERSION` | texto | `"2026-11-18.endive"` | live | — | Versión de la API de Stripe que se manda en la cabecera `Stripe-Version` de cada llamada (una actualización de tu cuenta nunca cambia la integración por sorpresa). Pon la misma versión en tu endpoint de webhooks del panel de Stripe. |
| `PAYMENTS.PROVIDERS.STRIPE.WEBHOOK_TOLERANCE_SECONDS` | número | `300` | live | — | La marca de tiempo más vieja que se acepta en `Stripe-Signature`. |
| `PAYMENTS.PROVIDERS.STRIPE.WALLETS` | booleano | `true` | live | — | Ofrecer Apple Pay y Google Pay (tarjetas en Stripe): `GET /app/capabilities` dice `billing.wallets: ["apple_pay", "google_pay"]` mientras Stripe está encendido; `false` = `[]`. Cada dominio de la web debe estar registrado en Stripe: `npm run tenshi -- payments stripe-domain <host>` ([pagos 3.7](modules/payments.md#37-apple-pay-y-google-pay-con-stripe)). |
| `PAYMENTS.PROVIDERS.PAYPAL.ENABLED` | booleano | `false` | live | — | PayPal Orders v2 (redirección). |
| `PAYMENTS.PROVIDERS.PAYPAL.MODE` | `"sandbox"` o `"live"` | `"sandbox"` | live | — | Elige el host de PayPal. |
| `PAYMENTS.PROVIDERS.PAYPAL.CLIENT_ID` | texto | — | live | `TENSHI_PAYMENTS_PAYPAL_CLIENT_ID` | Client id de tu aplicación REST. |
| `PAYMENTS.PROVIDERS.PAYPAL.CLIENT_SECRET` | texto (secreto) | — | live | `TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET` | Su secreto. |
| `PAYMENTS.PROVIDERS.PAYPAL.WEBHOOK_ID` | texto | — | live | `TENSHI_PAYMENTS_PAYPAL_WEBHOOK_ID` | Id del webhook que creaste en PayPal; hace falta para verificar cada evento. |
| `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL` | `"manual"` o `"automatic"` | `"manual"` | live | — | Cómo se renueva un plan recurrente con PayPal. `"manual"`: una orden de PayPal por pago; el cliente paga cada periodo y recibe un aviso (`PLANS.RENEWAL_NOTICE_DAYS`); PayPal no guarda la tarjeta de una prueba gratis (`PLANS.TRIAL_PAYMENT_METHOD = "start"` necesita otro proveedor). `"automatic"`: una suscripción de PayPal cobra cada periodo sola y puede guardar la tarjeta de una prueba; cada precio necesita el id de su plan de PayPal en `PROVIDER_PRICE_IDS.PAYPAL` (`P-...`). Solo cambia las compras hechas después del cambio: las suscripciones que ya existen siguen renovándose como estaban. `GET /app/capabilities` lo muestra como `billing.paypal_renewal`. `tenshi init --paypal-renewal=manual\|automatic`. Ver [Pagos](modules/payments.md#renovación-con-paypal-manual-o-automática). |
| `PAYMENTS.PROVIDERS.PAYPAL.API_URL` | texto (URL) | `""` (según `MODE`) | live | — | Reemplazo de la dirección de la API. |
| `PAYMENTS.PROVIDERS.PAYPAL.BRAND_NAME` | texto | `""` | live | — | Nombre que se muestra en la página de PayPal. |
| `PAYMENTS.PROVIDERS.TILOPAY.ENABLED` | booleano | `false` | live | — | Tilopay (Costa Rica): redirección e incrustado (su SDK). |
| `PAYMENTS.PROVIDERS.TILOPAY.API_USER` | texto | — | live | `TENSHI_PAYMENTS_TILOPAY_API_USER` | Usuario de API de tu cuenta de Tilopay. |
| `PAYMENTS.PROVIDERS.TILOPAY.API_PASSWORD` | texto (secreto) | — | live | `TENSHI_PAYMENTS_TILOPAY_API_PASSWORD` | Contraseña de API. |
| `PAYMENTS.PROVIDERS.TILOPAY.API_KEY` | texto (secreto) | — | live | `TENSHI_PAYMENTS_TILOPAY_API_KEY` | Llave de API. |
| `PAYMENTS.PROVIDERS.TILOPAY.API_URL` | texto (URL) | `"https://app.tilopay.com"` | live | — | Dirección de la API (un solo host para pruebas y producción; las credenciales deciden). |
| `PAYMENTS.PROVIDERS.TILOPAY.LANGUAGE` | `"es"` o `"en"` | `"es"` | live | — | Idioma de la página donde el cliente guarda la tarjeta (`processTokenize`). Opcional: agrégala a la sección cuando necesites `"en"`. |
| `PAYMENTS.PROVIDERS.TILOPAY.PLATFORM` | texto | `"tenshi"` | live | — | Campo `platform` que se envía a Tilopay. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_FIRST_NAME` | texto | — | live | — | Se usa cuando el cliente no tiene nombre. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_LAST_NAME` | texto | — | live | — | Se usa cuando el cliente no tiene apellido. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_ADDRESS` | texto | — | live | — | Dirección de facturación que se envía a Tilopay (un backend normalmente no pide una). |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_ADDRESS2` | texto | — | live | — | Segunda línea de la dirección. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_CITY` | texto | — | live | — | Ciudad. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_STATE` | texto | — | live | — | Código del estado o la provincia (`CR-SJ`). |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_ZIP` | texto | — | live | — | Código postal. |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_COUNTRY` | texto | — | live | — | Código del país (`CR`). |
| `PAYMENTS.PROVIDERS.TILOPAY.BILL_TO_TELEPHONE` | texto | — | live | — | Teléfono. |
| `PAYMENTS.PROVIDERS.MANUAL.ENABLED` | booleano | `false` | live | — | Pagos manuales: SINPE Móvil, transferencia bancaria... El cliente sube un comprobante y un administrador lo aprueba. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.ENABLED` | booleano | — | live | — | Enciende un método (`SINPE_MOVIL`, `BANK_TRANSFER` o un nombre tuyo). |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.LABEL` | texto | — | live | — | Nombre que se muestra al cliente. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.PHONE` | texto | — | live | — | Teléfono de SINPE Móvil. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.BANK_NAME` | texto | — | live | — | Banco de una transferencia. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.IBAN` | texto | — | live | — | Cuenta (IBAN) de una transferencia. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.ACCOUNT_NAME` | texto | — | live | — | Titular de la cuenta. |
| `PAYMENTS.PROVIDERS.MANUAL.METHODS.<METHOD>.INSTRUCTIONS` | texto | — | live | — | Pasos que se muestran al cliente. Todo texto de un método, salvo `ENABLED`, se muestra en las instrucciones. |

### REPORTS

Mira [Reportes](modules/reports.md). El módulo `reports` está apagado si el archivo no lo nombra.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `REPORTS.TIMEZONE` | texto (IANA) | `""` | live | — | El reloj de los días, las semanas y los meses de los reportes (`"America/Costa_Rica"`). Vacío, o un nombre que no existe: el de los planes (`PLANS.TIMEZONE`). |
| `REPORTS.MAX_ROWS` | número | `1000` | live | — | Cuántas filas trae como máximo una respuesta en la pantalla (5000 como tope). Una con más dice `truncated`. |
| `REPORTS.MAX_EXPORT_ROWS` | número | `10000` | live | — | Cuántas filas trae como máximo un archivo (nunca menos que `MAX_ROWS`, 100000 como tope). |
| `REPORTS.TIMEOUT_MS` | número | `8000` | live | — | Pasado este tiempo la base de datos detiene la consulta y la ruta responde `503` (`report_too_slow`). De 500 a 60000. |
| `REPORTS.MAX_WIDGETS` | número | `20` | live | — | Cuántos gráficos tiene como máximo un reporte (50 como tope). |
| `REPORTS.MAX_PERSON`, `REPORTS.MAX_COMPANY` | número | `30`, `50` | live | — | Cuántos reportes guardan como máximo una persona y una empresa; uno más responde `409` (`too_many_dashboards`). |
| `REPORTS.TEMPLATES` | lista | `["team", "ai-usage", "platform"]` | live | — | Los reportes de Tenshi que están encendidos. `[]`: solo los de tu aplicación (`registerDashboard`). |
| `REPORTS.RATE_LIMIT.ENABLED`, `.MAX_REQUESTS`, `.WINDOW_SECONDS` | true / false, número | `true`, `120`, `60` | live | — | Las peticiones a los datos que puede hacer una persona en ese tiempo. |

Las preguntas en palabras son una pieza de la IA: `AI.FEATURES.REPORTS` y, por plan, `AI.PLAN_FEATURES` (`"reports"`).

### SCHEDULES

Mira [Programados](modules/schedules.md). El módulo `schedules` está apagado si el archivo no lo nombra, y necesita el módulo `queue` y `JOBS.ENABLED`.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `SCHEDULES.MAX_PERSON` | número | `20` | live | — | Cuántos programados tiene como máximo una persona en una empresa (200 como tope); uno más responde `409` (`too_many_schedules`). |
| `SCHEDULES.LATE_HOURS` | número | `12` | live | — | Una hora que pasó con el servidor detenido corre cuando vuelve, solo dentro de estas horas; pasadas, se salta (`late`). |
| `SCHEDULES.MAX_FAILURES` | número | `3` | live | — | Después de tantas fallas seguidas el programado se apaga solo y la persona recibe un aviso. |
| `SCHEDULES.EMAIL_FILES` | true / false | `true` | live | — | Si un reporte puede ir como archivo en el correo. `false`: el correo solo trae su enlace. |
| `SCHEDULES.HISTORY_DAYS` | número | `90` | live | — | Los días que se queda el historial; el trabajo diario `tenshi:purge-schedule-runs` borra las filas más viejas. `0`: siempre. |
| `SCHEDULES.RATE_LIMIT.ENABLED`, `.MAX_REQUESTS`, `.WINDOW_SECONDS` | true / false, número | `true`, `10`, `60` | live | — | Cuántas veces puede tocar una persona «correr ahora» en ese tiempo. |

Los créditos que puede usar cada vez vienen de los agentes: `AI.AGENTS.DEFAULT_MAX_CREDITS` (lo que se propone) y `AI.AGENTS.MAX_CREDITS` (lo máximo).

### CUSTOMER_CHAT

Mira [El chat para los clientes de tu cliente](modules/customer-chat.md). El módulo `customer_chat` está apagado si el archivo no lo nombra, y necesita los módulos `ai` y `rag`. Lo que configura cada empresa (saludo, color, fuentes, sitios, su propio límite del mes) está en su pantalla; estas claves son lo que ninguna empresa puede pasar.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `CUSTOMER_CHAT.BY_PLAN` | true / false | `true` | live | — | Con el módulo `billing` encendido, una empresa tiene el chat solo si su plan lista la función `customer_chat`; el límite `customer_chat_conversations_per_month` del plan pone el tope de su mes. `false`: todas las empresas, sin la función. |
| `CUSTOMER_CHAT.MAX_MESSAGE_CHARS` | número | `500` | live | — | El mensaje más largo de un visitante (de 50 a 4000); uno más largo responde `400` (`too_long`). |
| `CUSTOMER_CHAT.MAX_MESSAGES_PER_CONVERSATION` | número | `30` | live | — | Los mensajes de un visitante en una conversación (200 como tope); después el chat solo ofrece dejar el correo. |
| `CUSTOMER_CHAT.MAX_ORIGINS` | número | `10` | live | — | Los sitios web que puede anotar una empresa (50 como tope). |
| `CUSTOMER_CHAT.KEEP_DAYS` | número | `90` | live | — | Los días que se queda una conversación después de su último mensaje; el trabajo diario `tenshi:purge-customer-chat` borra las más viejas. `0`: siempre. |
| `CUSTOMER_CHAT.RATE_LIMIT.VISITOR`, `.ADDRESS` (`.ENABLED`, `.MAX_REQUESTS`, `.WINDOW_SECONDS`) | true / false, número | `true`, `10`, `60` y `true`, `30`, `60` | live | — | Los mensajes de un visitante y de una dirección (IP) en ese tiempo, además de `SERVER.RATE_LIMIT`; uno más responde `429` (`too_many`). |

### LEADS

Mira [Los contactos de la página de inicio](modules/leads.md). El módulo `leads` está apagado si el archivo no lo nombra, y necesita el módulo `notification`.

| Clave | Tipo | Por defecto | Aplicado | Variable | Qué hace |
|-------|------|-------------|----------|----------|----------|
| `LEADS.KEEP_DAYS` | número | `365` | live | — | Los días que un contacto se queda desde que lo dejaron; la tarea diaria `tenshi:purge-leads` borra los más viejos. `0`: siempre. Son datos de alguien que no es usuario: no los guardes más de lo que necesitas. |
| `LEADS.RATE_LIMIT.ENABLED`, `.MAX_REQUESTS`, `.WINDOW_SECONDS` | true / false, número | `true`, `5`, `600` | live | — | Los formularios que un visitante (IP) puede enviar en ese tiempo, además de `SERVER.RATE_LIMIT`; uno más responde `429`. |

### Claves eliminadas

Tenshi 2.0 no lee estas claves de la versión 1.x. El arranque solo imprime una advertencia cuando el archivo todavía tiene alguna.

| Clave eliminada | Usa esto en su lugar |
|-----------------|----------------------|
| `AI.ENABLED`, `OAUTH.ENABLED`, `PAYMENTS.ENABLED`, `WEBHOOKS.ENABLED`, `QUEUE.ENABLED`, `VECTOR.ENABLED` | `MODULES.ai`, `MODULES.oauth`, `MODULES.payments`, `MODULES.webhooks`, `MODULES.queue`, `MODULES.vector` |
| `SERVER.MAX_REQUEST_PER_SECOND` | `SERVER.RATE_LIMIT` (`MAX_REQUESTS` y `WINDOW_SECONDS`) |
| `SUPER_ADMIN.ROLE_CODE` | `SERVER.SUPER_ADMIN_ROLE` |
| `SERVER.CUSTOMER_REGULAR_ROLE` | `ROLES.CLIENT_ROLE` (y el rol por defecto de la base de datos) |
| `EMAIL.SERVICE` | `EMAIL.HOST`, `EMAIL.PORT` y `EMAIL.SECURE` de tu proveedor |
| `URL_FILES.ROLES_JSON`, `ROLES.SOURCE` | Nada: los roles siempre vienen de la base de datos. `npm run roles:import -- <roles.json>` trae un archivo viejo. |
| `TEST.ROLE_TEST` | Nada: solo lo usaba una prueba unitaria. |
| `AI.RAG.HYBRID` | Nada: el RAG es híbrido siempre que el módulo `embeddings` esté encendido. |
| `AI.CHAT.SYSTEM_PROMPT` | El prompt `ai.chat` del registro de prompts. |
| `PLANS.CATALOG`, `PLANS.DEFAULT_PLAN` | Los planes en la base de datos (rutas de administración `/plan`, `/plan_price`). |

## Variables de entorno del proceso

Estas no son claves del archivo; cambian cómo arranca el proceso.

| Variable | Qué hace |
|----------|----------|
| `NODE_ENV` | `production` elige `tenshi-config.prod.json` (cuando no hay `TENSHI_ENV`) y enciende la protección de arranque. `test` lo fijan las pruebas: el archivo `.env` no se lee. |
| `TENSHI_ENV` | El entorno: `local`, `dev`, `staging`, `prod` o un nombre tuyo en minúsculas. Tenshi lee `tenshi-config.<nombre>.json`. Gana a `NODE_ENV` y pierde contra `TENSHI_CONFIG`. |
| `TENSHI_CONFIG` | Ruta del archivo de configuración (absoluta, o relativa a la carpeta de trabajo). Gana a `TENSHI_ENV` y a `NODE_ENV`. |
| `TENSHI_MIGRATIONS_DIRS` | Carpetas extra de migraciones, separadas por `;` (Windows) o `:` (Linux, macOS). Las pruebas lo usan. |
| `TENSHI_INSTANCES` | Procesos del clúster (por defecto `2`; `max` = uno por CPU). Lo leen `ecosystem.config.js` y el clúster nativo. |
| `TENSHI_CLUSTER_MODE` | `native` obliga a usar el clúster de Node (`scripts/native-cluster.js`) aunque `pm2` esté instalado. Sin ella, `npm run start:cluster` usa `pm2` cuando lo encuentra, y el clúster nativo cuando no. |
| `TENSHI_CLUSTER_PID_FILE` | Archivo donde el clúster nativo escribe el id de su proceso (por defecto `.tenshi-cluster.pid` en el proyecto). `reload`, `status` y `stop` encuentran el clúster por medio de él. |
| `TENSHI_CLUSTER_SCRIPT` | El script que ejecuta cada «worker» (por defecto `build/src/server.js`). |
| `TENSHI_PM2_NAME`, `TENSHI_MAX_MEMORY`, `PM2_HOME` | Nombre de la aplicación en PM2 (por defecto `tenshi`), límite de memoria antes de un reinicio (por defecto `512M`), carpeta de PM2 (por defecto `.pm2/` en el proyecto). |
| `TENSHI_MCP_URL`, `TENSHI_MCP_TOKEN` | Para `npm run mcp:stdio` (el puente stdio para clientes MCP). `TENSHI_MCP_TOKEN` es el token MCP de `POST /mcp/tokens` (nunca un argumento); `TENSHI_MCP_URL` es dónde corre Tenshi (por defecto `http://localhost:<SERVER.PORT>/mcp`). |
| `TENSHI_ENV_FILE` | Ruta de un archivo `CLAVE=VALOR` fuera del repositorio. El servidor y **todos los comandos** (`setup`, `migration:*`, `tenancy:*`, `rag:*`, `doctor`, `config check`, `test:sandbox`) aplican sus variables `TENSHI_*` antes del `.env` del proyecto (una variable ya puesta en el proceso gana); una ruta que no existe los detiene. Los nombres cortos `DB_TYPE`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` del archivo de las pruebas valen por `TENSHI_DB_*`. Las pruebas (`NODE_ENV=test`) solo toman la base de datos de él (`DB_*`, y `DB_NAME_E2E` para e2e). Mira [Despliegue](DEPLOYMENT.md#los-comandos-el-archivo-de-entorno-y-powershell). |
| `TENSHI_TEST_DB_HOST`, `TENSHI_TEST_DB_PORT`, `TENSHI_TEST_DB_USER`, `TENSHI_TEST_DB_PASSWORD`, `TENSHI_TEST_DB_NAME`, `TENSHI_TEST_DB_NAME_E2E`, `TENSHI_REQUIRE_DB_TESTS` | Datos de la base de datos de pruebas para CI, y «falla en lugar de omitir cuando no hay base de datos». Mira [TESTING](TESTING.md). |
| `TENSHI_AI_OLLAMA_TESTS`, `TENSHI_OLLAMA_TEST_URL`, `TENSHI_OLLAMA_TEST_MODEL` | La prueba opcional contra un Ollama real. Mira [TESTING](TESTING.md). |

Las recetas de clúster y de despliegue están en [DEPLOYMENT](DEPLOYMENT.md).

## Guías relacionadas

| Área | Guía |
|------|------|
| Primeros pasos | [Primeros pasos](GETTING-STARTED.md) · [Arquitectura](ARCHITECTURE.md) · [Actualizar](UPGRADING.md) |
| Autenticación y seguridad | [Autenticación y OAuth](modules/auth.md) · [Autenticación de dos factores](modules/two-factor.md) · [Roles y permisos](modules/roles-and-permissions.md) · [Multi-tenant](modules/multi-tenant.md) · [Privacidad](modules/privacy.md) |
| Dinero | [Facturación](modules/billing.md) · [Pagos](modules/payments.md) · [Créditos de IA](modules/credits.md) |
| Rendimiento y trabajos | [Caché](modules/cache.md) · [Cola y trabajos](modules/queue-and-jobs.md) · [Webhooks](modules/webhooks.md) · [Subidas](modules/uploads.md) |
| IA | [IA y agentes](modules/ai-and-agents.md) · [Embeddings, RAG y coincidencia semántica](modules/embeddings-and-rag.md) · [Guardrails](modules/guardrails.md) · [MCP](modules/mcp.md) · [Prompts y evaluaciones](modules/prompts-and-evals.md) |
| Plataforma | [OpenAPI y el generador](modules/openapi-and-generator.md) · [Auditoría y logs](modules/audit-and-logs.md) · [Notificaciones y email](modules/notifications-and-email.md) · [Plataforma: config, flags, UDC, health, preferencias](modules/platform.md) |

---
**Anterior:** [Arquitectura](ARCHITECTURE.md) · **Siguiente:** [Despliegue](DEPLOYMENT.md) · **Índice:** [Índice de la documentación](README.md)
