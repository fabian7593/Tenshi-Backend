# Despliegue

> English: [docs/en/DEPLOYMENT.md](../en/DEPLOYMENT.md)

Cómo poner Tenshi en producción: elegir una de dos formas de correrlo (Docker, o un servidor con PM2), dar a cada entorno su propio archivo de configuración, mantener los secretos fuera de git, ejecutar las migraciones y comprobar que está sano. Todo lo de aquí se revisó contra `Dockerfile`, `scripts/cluster.js`, `scripts/native-cluster.js`, `ecosystem.config.js`, `deploy-prod.sh`, `package.json` y `.github/workflows/ci.yml`.

## Contenido

- [Dos formas de correrlo](#dos-formas-de-correrlo)
- [Un archivo de configuración por entorno](#un-archivo-de-configuración-por-entorno)
- [Camino A: Docker](#camino-a-docker)
- [Camino B: un servidor con PM2](#camino-b-un-servidor-con-pm2)
- [Compila la aplicación](#compila-la-aplicación)
- [Configuración de producción y secretos](#configuración-de-producción-y-secretos)
- [Varios procesos: clúster nativo o pm2](#varios-procesos-clúster-nativo-o-pm2)
- [Migraciones en producción](#migraciones-en-producción)
- [Los comandos, el archivo de entorno y PowerShell](#los-comandos-el-archivo-de-entorno-y-powershell)
- [Respaldos](#respaldos)
- [`openapi.json` debe desplegarse](#openapijson-debe-desplegarse)
- [HTTPS y un proxy inverso](#https-y-un-proxy-inverso)
- [Dominios propios de tus clientes](#dominios-propios-de-tus-clientes)
- [Health, ready y apagado ordenado](#health-ready-y-apagado-ordenado)
- [Estado compartido con varios procesos](#estado-compartido-con-varios-procesos)
- [El CI de GitHub](#el-ci-de-github)
- [El script `deploy-prod.sh`](#el-script-deploy-prodsh)
- [Lista de revisión para producción](#lista-de-revisión-para-producción)
- [Pruébalo tú](#pruébalo-tú)

## Dos formas de correrlo

Las dos son de primera clase y las dos corren la misma aplicación compilada, con los mismos archivos de configuración y el mismo `config check`. Elige por dónde están tus servidores, no por cuál es «la de verdad».

| | **A. Docker** | **B. Un servidor con PM2** |
|---|---|---|
| Necesitas | Docker en el host (o un orquestador) | Node.js LTS, `npm i -g pm2` y un proxy inverso (Nginx) en el servidor |
| La aplicación vive en | una imagen hecha con el `Dockerfile` | una carpeta del servidor (`npm ci`, `npm run build`) |
| Procesos | `node scripts/cluster.js runtime`, **2 por defecto** (`TENSHI_INSTANCES`) | `pm2` en modo clúster (`ecosystem.config.js`), **2 por defecto** |
| Arranca de nuevo tras un reinicio | `--restart unless-stopped` | `pm2 startup` y `pm2 save` |
| Recarga sin caída | un orquestador, o `docker exec ... npm run cluster:reload` | `npm run cluster:reload` |
| Los secretos vienen de | `--env-file` o el almacén de secretos de la plataforma | un `.env` junto a la configuración (modo 600) o el entorno del servicio |
| Lee | [Camino A](#camino-a-docker) | [Camino B](#camino-b-un-servidor-con-pm2) |

Lo que es igual en las dos: [un archivo por entorno](#un-archivo-de-configuración-por-entorno), [la compilación](#compila-la-aplicación), [los secretos](#configuración-de-producción-y-secretos), [las migraciones](#migraciones-en-producción), [HTTPS detrás de un proxy](#https-y-un-proxy-inverso) y [las rutas de salud](#health-ready-y-apagado-ordenado).

## Un archivo de configuración por entorno

`TENSHI_ENV` elige el archivo del entorno: `TENSHI_ENV=staging` lee `tenshi-config.staging.json`, `TENSHI_ENV=prod` lee `tenshi-config.prod.json`, y así con `local`, `dev` o el nombre que elijas (una palabra en minúsculas). El orden que sigue Tenshi:

| Orden | Qué | Archivo |
|-------|-----|---------|
| 1 | `TENSHI_CONFIG=<ruta>` | ese archivo |
| 2 | `TENSHI_ENV=<nombre>` | `tenshi-config.<nombre>.json` |
| 3 | `NODE_ENV=production` | `tenshi-config.prod.json` |
| 4 | nada | `tenshi-config.json` (desarrollo) |

Los archivos de los entornos **se suben a git**: no llevan secretos. Los secretos viven en `.env` o en variables `TENSHI_*`, y solo `tenshi-config.local.json` (tu propia máquina) lo ignora git. El instalador (`npm run tenshi init`) escribe los archivos de los entornos que elijas.

Antes de cada despliegue, deja que el pipeline revise el entorno. Lee el archivo como lo hará el servidor (con el `.env` y las variables), imprime **nombres, nunca valores**, y sale con error cuando algo detendría al servidor:

```bash
npm run tenshi config check -- --env=staging
npm run config:check:prod -- --env=prod        # desde la compilación, sin ts-node (Docker, un servidor)
```

```text
Tenshi config check: environment prod, file tenshi-config.prod.json, production rules
  PROBLEM  JWT.MAIN_TOKEN.SECRET_KEY is empty (variable TENSHI_JWT_MAIN_SECRET)
  warning  MODULES.payments is on but no provider of PAYMENTS.PROVIDERS is enabled (add the section and ENABLED: true)
FAILED: 1 problem(s), 1 warning(s).
```

Revisa la forma del archivo y las claves que conoce, los módulos que necesitan otro módulo, la [guardia de arranque](#la-guardia-de-arranque) (siempre con `--env=prod`; `--production` la fuerza en otro entorno) y que cada secreto que necesitan los módulos que prendiste exista en el entorno. `--strict` hace que los avisos también fallen, y `--json` imprime el resultado para una herramienta. No abre la base de datos.

## Camino A: Docker

**El camino fácil, con la web incluida.** Si usas la web de Tenshi, su Docker Compose levanta la base de datos, el backend, la web y el certificado de tu dominio con un solo comando: [la guía de la web](https://github.com/fabian7593/Tenshi-Frontend/blob/main/docs/es/deployment.md#docker-compose). Los pasos de abajo son para el backend solo.

La imagen nunca guarda una configuración ni un secreto. Montas el archivo del entorno y pasas los secretos al ejecutar. Pon los archivos junto al `Dockerfile`, luego construye, revisa y ejecuta:

```bash
docker build -t tenshi-backend .
docker network create tenshi          # una vez: la red que comparten los contenedores

# 1. revisa la configuración dentro de la imagen, con las mismas reglas que aplicará el servidor
docker run --rm --env-file .env.production \
  -v "$(pwd)/tenshi-config.prod.json:/app/tenshi-config.prod.json:ro" \
  -e TENSHI_ENV=prod \
  tenshi-backend node build/tenshi/cli/config.js check

# 2. la primera vez: crea las tablas y el primer administrador
docker run --rm --network tenshi --env-file .env.production \
  -v "$(pwd)/tenshi-config.prod.json:/app/tenshi-config.prod.json:ro" \
  -e TENSHI_ENV=prod \
  tenshi-backend npm run setup:prod -- --yes

# 3. ejecútala
docker run -d -p 3000:3000 --name tenshi-backend-app \
  --restart unless-stopped --network tenshi \
  --env-file .env.production \
  -v "$(pwd)/tenshi-config.prod.json:/app/tenshi-config.prod.json:ro" \
  -v tenshi-files:/app/storage \
  -e TENSHI_ENV=prod \
  tenshi-backend

curl http://localhost:3000/health
```

```json
{ "status": "ok" }
```

**¿Qué escribo en `DB.HOST`?** Dentro de un contenedor, `localhost` es el contenedor mismo, nunca tu servidor:

| Dónde está tu base de datos | `DB.HOST` |
|---|---|
| En otro contenedor | Su nombre, y arráncalo también con `--network tenshi` |
| Instalada en el mismo servidor | `host.docker.internal`, y agrega `--add-host=host.docker.internal:host-gateway` a los pasos 2 y 3. La base de datos tiene que escuchar en esa dirección y aceptar al usuario desde ahí |
| En otro servidor, o administrada | Su dirección |

**Los archivos de tus usuarios** viven en el volumen `tenshi-files`, así que sobreviven a una versión nueva del contenedor. Sin esa línea se pierden cada vez que lo reemplazas. Con S3 (`FILE_STORAGE.PROVIDER`) no lo necesitas.

Para otro entorno usa su archivo y su nombre (`tenshi-config.staging.json` y `-e TENSHI_ENV=staging`). `deploy-prod.sh` hace los pasos 1 y 3 por ti (mira [el script](#el-script-deploy-prodsh)).

Lo que pasó:

1. La primera etapa instaló las dependencias y ejecutó `npm run build`, y luego quitó las dependencias de desarrollo.
2. La segunda etapa copió solo la aplicación compilada, `scripts/`, `ecosystem.config.js` y `openapi.json`. Corre como el usuario `node`, no como root.
3. La imagen define `NODE_ENV=production`, así que la guardia de arranque está activa, y `TENSHI_ENV=prod` hace que Tenshi lea el archivo que montaste. (Sin `TENSHI_ENV`, `NODE_ENV=production` solo también lee `tenshi-config.prod.json`.)
4. El comando es `node scripts/cluster.js runtime`: **2 procesos** por defecto, en primer plano. [Varios procesos](#varios-procesos-clúster-nativo-o-pm2) explica cómo cambiarlo.

Si falta la configuración montada o tiene secretos de desarrollo, el servidor se niega a arrancar (mira [la guardia de arranque](#configuración-de-producción-y-secretos)). El archivo `.env.production` es tuyo: nunca lo subas a git ni lo pongas en la imagen (`.dockerignore` ya lo deja fuera).

**Recibos en chino o japonés.** Las fuentes de `PAYMENTS.RECEIPTS.FONTS` son archivos tuyos, así que tampoco están en la imagen: monta su carpeta igual que la configuración, `-v "$(pwd)/fonts:/app/fonts:ro"` ([Idiomas](modules/i18n.md#el-pdf-del-recibo-en-chino-y-japonés)).

## Camino B: un servidor con PM2

Un servidor Linux que administras tú. Cada paso es un comando que puedes copiar; cambia `example.com` y la carpeta por las tuyas.

1. **Node.js LTS.** Tenshi necesita Node 22.13 o más nuevo. Usa el paquete de tu distribución, NodeSource o `nvm`, y compruébalo:

   ```bash
  node -v    # v22.13 o más nuevo (también se prueban v24 y v26)
   ```

2. **PM2**, de forma global (no es una dependencia de Tenshi, mira [ADR 0016](adr/0016-native-cluster-pm2-optional.md)):

   ```bash
   npm i -g pm2
   ```

3. **El código y la compilación.** La compilación necesita las dependencias de desarrollo; quítalas después:

   ```bash
   git clone https://github.com/fabian7593/Tenshi-Backend.git /srv/tenshi && cd /srv/tenshi
   npm ci
   npm run build
   npm prune --omit=dev
   ```

4. **La configuración.** `tenshi-config.prod.json` viene con el código (sin secretos). Los secretos van en un `.env` **junto a él**, legible solo por el usuario que corre la aplicación; Tenshi lo lee solo:

   ```bash
   cat > .env <<'EOF'
   TENSHI_DB_PASSWORD=<tu-contraseña-de-bd>
   TENSHI_JWT_MAIN_SECRET=<48+ caracteres aleatorios>
   TENSHI_JWT_REFRESH_SECRET=<otro>
   TENSHI_JWT_FORGOT_SECRET=<otro>
   TENSHI_JWT_REGISTER_SECRET=<otro>
   TENSHI_SECRET_API_KEY=<32+ caracteres aleatorios>
   TENSHI_SUPER_ADMIN_PASSWORD=<una contraseña fuerte>
   EOF
   chmod 600 .env
   ```

5. **Revísala** (solo nombres; falla cuando algo falta):

   ```bash
   export NODE_ENV=production TENSHI_ENV=prod
   npm run config:check:prod
   ```

6. **Las tablas.** La primera vez `npm run setup:prod -- --yes` (crea la base si falta, ejecuta las migraciones y crea el primer administrador). Después, `npm run migration:run:prod` antes de cada versión. [Migraciones en producción](#migraciones-en-producción) tiene los detalles.

7. **Arráncala** con PM2 en modo clúster (2 procesos por defecto; `TENSHI_INSTANCES=max` usa todas las CPU):

   ```bash
   pm2 start ecosystem.config.js --update-env
   pm2 list
   curl http://127.0.0.1:3000/health
   ```

   `npm run start:cluster` hace lo mismo y usa PM2 cuando lo encuentra. Sin PM2 cae al clúster nativo de Node, con las mismas variables ([mira la tabla](#varios-procesos-clúster-nativo-o-pm2)).

8. **Que arranque tras un reinicio.** `pm2 startup` imprime un comando; ejecútalo como dice la línea (con `sudo`) y guarda la lista:

   ```bash
   pm2 startup
   pm2 save
   ```

9. **Nginx delante, con TLS.** Tenshi habla HTTP plano; Nginx termina el HTTPS. Un bloque `server` mínimo (consigue el certificado con la herramienta que prefieras, por ejemplo Certbot):

   ```nginx
   server {
       listen 443 ssl;
       server_name api.example.com;
       ssl_certificate     /etc/letsencrypt/live/api.example.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/api.example.com/privkey.pem;

       client_max_body_size 100m;          # tu subida más grande

       location / {
           proxy_pass http://127.0.0.1:3000;
           proxy_set_header Host $host;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_set_header Range $http_range;
       }
   }
   ```

   Luego pon `SERVER.TRUST_PROXY` en `1` en `tenshi-config.prod.json` (un proxy), como explica [HTTPS y un proxy inverso](#https-y-un-proxy-inverso).

10. **La siguiente versión**, sin caída:

    ```bash
    git pull && npm ci && npm run build && npm prune --omit=dev
    npm run config:check:prod
    npm run migration:run:prod
    npm run cluster:reload
    ```

    PM2 arranca los procesos nuevos, espera su mensaje `ready` y solo entonces termina los viejos.

## Compila la aplicación

Tenshi está escrito en TypeScript. Producción corre el JavaScript compilado que está en `build/`.

| Comando | Qué hace |
|---------|----------|
| `npm run build` | `clean` (borra `build/`), `compile` (`tsc -p tsconfig.build.json`), `copy-assets` (copia las plantillas y los datos JSON que `tsc` no copia). |
| `npm start` | `node build/src/server.js`: un solo proceso. `npm run prod` es lo mismo. |
| `npm run start:cluster` | Varios procesos (siguientes secciones). |
| `npm run typecheck` | Solo tipos, sin salida. Ejecútalo en CI antes de compilar. |

La compilación mantiene la estructura de carpetas (`build/src` y `build/tenshi`), porque los alias de importación dependen de ella. Nunca ejecutes `npm start` antes de `npm run build`: `build/src/server.js` no existirá. `scripts/cluster.js` lo comprueba e imprime `Build the app first: npm run build`.

## Configuración de producción y secretos

Tenshi lee un archivo JSON y deja que las variables de entorno lo sobrescriban. La referencia completa es [Configuración](CONFIGURATION.md); aquí está la parte que importa para el despliegue.

| Archivo | En git | Se usa cuando |
|---------|--------|---------------|
| `tenshi-config.json` | sí (solo valores de desarrollo) | desarrollo y pruebas |
| `tenshi-config.<entorno>.json` | sí, **sin secretos** | `TENSHI_ENV=<entorno>` (`staging`, `prod`...) |
| `tenshi-config.prod.json` | sí, sin secretos | `NODE_ENV=production` cuando no hay `TENSHI_ENV` |
| `tenshi-config.local.json` | **no** (`.gitignore`) | `TENSHI_ENV=local`, en tu máquina |
| cualquier ruta en `TENSHI_CONFIG` | no | gana sobre todos los anteriores |

Un proyecto que guardaba secretos reales dentro de su `tenshi-config.prod.json` (una costumbre de 1.x) los pasa a `.env` o a variables antes de subir el archivo a git: `npm run tenshi config check` avisa de cada secreto que encuentra escrito en un archivo que se sube. Una configuración mínima de producción es el archivo para los valores que no son secretos y **variables de entorno para los secretos**:

```bash
export NODE_ENV=production
export TENSHI_DB_PASSWORD='<your-db-password>'
export TENSHI_JWT_MAIN_SECRET='<48+ random characters>'
export TENSHI_JWT_REFRESH_SECRET='<another one>'
export TENSHI_JWT_FORGOT_SECRET='<another one>'
export TENSHI_JWT_REGISTER_SECRET='<another one>'
export TENSHI_SECRET_API_KEY='<32+ random characters>'
export TENSHI_SUPER_ADMIN_PASSWORD='<a strong password>'
```

Genera un secreto aleatorio con `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

El archivo `.env` también funciona: Tenshi copia al entorno las líneas `KEY=VALUE` de un `.env` que esté **junto al archivo de configuración en uso**. Una variable ya definida en el entorno real gana sobre `.env`. En Docker, los archivos `.env` se excluyen a propósito del contexto de construcción: pásalos al ejecutar con `--env-file ./.env.production`.

### La guardia de arranque

Con `NODE_ENV=production` el servidor **se niega a arrancar** (y se niega a una recarga en caliente) cuando hay algo inseguro configurado. El error nombra las claves, nunca los valores. Las revisiones principales:

- el archivo en uso es el `tenshi-config.json` que está en git;
- un secreto JWT, `SERVER.SECRET_API_KEY`, `SUPER_ADMIN.PASSWORD` o `DB.PASSWORD` está vacío, todavía tiene un valor `dev-only` o mide menos de 32 caracteres; dos secretos JWT son iguales;
- `SERVER.IS_DEBUGGING` o `DB.SYNCHRONIZE` es `true`;
- faltan las llaves de cifrado de los módulos que activaste (dos factores, webhooks, MCP);
- las URL de retorno de OAuth y de pagos no son `https`, o está activo el proveedor de pagos `FAKE`, el proveedor de IA `fake` o el proveedor de embeddings `fake`.

La lista completa está en [Configuración, guardia de arranque en producción](CONFIGURATION.md#protección-de-arranque-en-producción). Toma un rechazo como un regalo: encontró el error antes que tus usuarios.

### Manejo de secretos

- Nunca pongas un secreto en la imagen, en una línea de comandos (el historial del shell y `ps` lo muestran), en un log ni en un archivo que esté en git.
- Prefiere el almacén de secretos de tu plataforma (secretos de Docker/Compose, secretos de Kubernetes, el gestor de secretos de tu nube) e inyéctalo como variables de entorno.
- Genera secretos **distintos** para cada entorno. Rota un secreto si alguna vez se pegó en un lugar donde no debía estar.
- Las llaves de cifrado (`TENSHI_TWO_FACTOR_ENCRYPTION_KEY`, `TENSHI_WEBHOOKS_ENCRYPTION_KEY`, `TENSHI_MCP_ENCRYPTION_KEY`) protegen datos ya guardados. **Si pierdes una, esos datos no se pueden recuperar.** Guarda copias de seguridad aparte de la base de datos.

## Varios procesos: clúster nativo o pm2

Un proceso de Node usa un solo núcleo de CPU. Para usarlos todos, y para recargar sin tiempo de caída, corre varios procesos que comparten el puerto. `npm run start:cluster` lo hace; la elección entre los dos motores es automática.

```mermaid
flowchart TD
    A["npm run start:cluster"] --> B{"¿TENSHI_CLUSTER_MODE=native?"}
    B -- sí --> N["clúster nativo de Node"]
    B -- no --> C{"¿pm2 está en el PATH?"}
    C -- sí --> P["pm2 con ecosystem.config.js"]
    C -- no --> N
```

| | Clúster nativo | pm2 |
|---|---|---|
| Dependencia | ninguna (el módulo `cluster` de Node) | `npm i -g pm2` (global, **no** es una dependencia de Tenshi) |
| Licencia | Apache-2.0 (parte de Tenshi) | AGPL-3.0 (mira el [ADR 0016](adr/0016-native-cluster-pm2-optional.md)) |
| Corre como | proceso en **primer plano** (sin demonio) | demonio en segundo plano (`start`) o en primer plano (`pm2-runtime`) |
| Recarga sin caída | `SIGUSR2` en Linux y macOS; **no en Windows** | sí, en todos los sistemas |
| Archivo de configuración | ninguno: variables de entorno | `ecosystem.config.js` |

### Los comandos

| Comando | Clúster nativo | pm2 |
|---------|----------------|-----|
| `npm run start:cluster` | corre el clúster en esta terminal; `Ctrl+C` lo termina en orden | `pm2 start ecosystem.config.js --update-env` |
| `npm run start:cluster:foreground` | igual que arriba (para Docker y systemd) | `pm2-runtime` |
| `npm run cluster:reload` | envía `SIGUSR2`: los «workers» se reemplazan uno por uno, cada uno solo después de que el nuevo dice "ready" | `pm2 reload` |
| `npm run cluster:status` | dice si está corriendo (lee `.tenshi-cluster.pid`) | `pm2 list` |
| `npm run cluster:stop` | le pide al clúster que está corriendo que se detenga (`SIGTERM`) | `pm2 delete` + `pm2 kill` |

Sin pm2, `status`, `stop` y `reload` hablan con el clúster por medio del archivo de pid `.tenshi-cluster.pid` (está en `.gitignore`; cámbialo de lugar con `TENSHI_CLUSTER_PID_FILE`). En Windows el clúster nativo no puede recargar: deténlo y vuelve a iniciarlo, o instala pm2.

### Cuántos procesos

| Variable | Significado |
|----------|-------------|
| `TENSHI_INSTANCES` | Número de procesos. Por defecto **2**. `max` significa uno por CPU. `1` da un solo proceso (bueno para un proceso por contenedor). |
| `TENSHI_CLUSTER_MODE=native` | Usa el clúster nativo aunque pm2 esté instalado. |
| `TENSHI_PM2_NAME` | Nombre de la aplicación en pm2 (por defecto `tenshi`). |
| `TENSHI_MAX_MEMORY` | pm2 reinicia un proceso que pase de esta memoria (por defecto `512M`). |

Cada proceso recibe `NODE_APP_INSTANCE` de `0` a `N-1`. **Los trabajos programados corren solo en la instancia 0**, para que un trabajo no se ejecute dos veces.

El clúster nativo también reinicia un «worker» que muere (esperando más cada vez que falla de inmediato, y rindiéndose después de 5 fallos rápidos), y detiene todo en orden con `SIGINT` o `SIGTERM`.

### En Docker

El `Dockerfile` tiene `ARG WITH_PM2=true`:

```bash
docker build -t tenshi-backend .                                   # pm2 instalado en la imagen
docker build --build-arg WITH_PM2=false -t tenshi-backend .        # clúster nativo, sin software AGPL en la imagen
docker run -d -p 3000:3000 -e TENSHI_INSTANCES=1 ... tenshi-backend  # un proceso por contenedor
```

Si escalas con réplicas de Kubernetes o de Compose, un proceso por contenedor (`TENSHI_INSTANCES=1`) es perfectamente válido.

## Migraciones en producción

Las tablas las crean las migraciones, nunca `synchronize` (la guardia rechaza `DB.SYNCHRONIZE=true` en producción). La aplicación compilada no tiene `ts-node`, así que usa los scripts `:prod`:

| Comando | Uso |
|---------|-----|
| `npm run setup:prod` | Primera instalación: crea la base de datos si falta, ejecuta las migraciones y las semillas, crea el super admin. |
| `npm run migration:status:prod` | Qué está pendiente. |
| `npm run migration:run:prod` | Aplica las migraciones pendientes. |
| `npm run migration:revert:prod` | Revierte la última. |
| `npm run module:status:prod` | Qué módulos están activos e instalados. |

Ejecuta las migraciones **una sola vez, antes** de iniciar la versión nueva. Lo mismo vale en un contenedor:

```bash
docker exec tenshi-backend-app npm run migration:run:prod
```

La alternativa es `DB.MIGRATIONS_RUN=true`: cada proceso ejecuta las migraciones pendientes al arrancar, de una en una, con un bloqueo. Es cómodo para proyectos pequeños; en los más grandes un paso separado es más fácil de razonar, y una migración que falla detiene el despliegue en lugar de dejar a la mitad de los procesos. Haz una copia de seguridad de la base de datos antes de una versión que tenga migraciones. Las migraciones solo agregan; Tenshi nunca borra datos por ti.

### Los comandos, el archivo de entorno y PowerShell

Todos los comandos (`setup`, `migration:*`, `module:*`, `tenancy:*`, `rag:*`, `doctor`, `config check`, `test:sandbox`) leen su configuración igual que el servidor: `tenshi-config.json` (o el de `TENSHI_ENV`), luego las variables `TENSHI_*` del proceso, luego el `.env` junto al archivo. Desde la 2.1 también leen **`TENSHI_ENV_FILE`**: la ruta de un archivo `CLAVE=VALOR` (guardado fuera del repositorio) cuyas variables `TENSHI_*` se aplican antes que todo, salvo las que ya estén puestas en el proceso. Los nombres cortos `DB_TYPE`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` y `DB_NAME` del archivo que usan las pruebas valen por `TENSHI_DB_*`, así que el mismo archivo sirve para las pruebas y para los comandos que trabajan sobre una base de pruebas. Una ruta que no existe detiene el comando (nunca cae a la base del archivo de configuración). `test:sandbox` también lo lee cuando `TENSHI_SANDBOX_ENV_FILE` no está puesta.

```powershell
$env:TENSHI_ENV_FILE = '..\secretos\staging.env'     # PowerShell
npm run migration:status
```

> **En PowerShell de Windows**, escribe el doble guion entre comillas, `npm run rag:rebuild-fulltext '--' --flag`, o el flag puede llegarle a npm en vez de al comando. También puedes llamar a `node` directo (`node build/tenshi/cli/rag.js rebuild-fulltext`, o `npx.cmd ts-node ... tenshi/cli/rag.ts` desde las fuentes).

**`npm run doctor`** lee la base de datos y dice qué está dañado, con el comando exacto que lo repara. Hoy revisa el índice FULLTEXT del RAG (`rag_chunks`): después de un apagado brusco de MariaDB la búsqueda por palabras puede no encontrar nada aunque las filas estén ahí; `doctor` lo dice y nombra `npm run rag:rebuild-fulltext`, que funciona con el módulo `ai` apagado. El servidor también escribe ese aviso al arrancar (nunca detiene el arranque). También dice cuando hay precios por asiento a la venta con `TENANCY.SEATS` apagado (revisión `seat-prices`: quedan ocultos y nadie los puede comprar) y, en PostgreSQL y SQL Server, qué falta en la versión o en los ajustes de la base (revisión `engine`). `doctor` solo lee y sale con 1 si hay un problema, así que un CI puede usarlo.

## Respaldos

Copia cuatro cosas cada día, a **otro** lugar:

| Qué | Dónde está |
|---|---|
| La base de datos | Mira los comandos de abajo |
| Los archivos de tus usuarios | `FILE_STORAGE.LOCAL.PATH` (`storage/files`; con Docker, el volumen `tenshi-files`). Con S3, activa sus versiones |
| Los secretos | El `.env` del servidor. Sin sus llaves de cifrado nadie puede leer los códigos 2FA ni los secretos de los webhooks de la copia |
| Los ajustes | `tenshi-config.prod.json` |

| Motor | Copiar | Restaurar, en una base de datos vacía |
|---|---|---|
| MariaDB | `mariadb-dump --single-transaction -u <user> -p <database> > backup.sql` | `mariadb -u <user> -p <database> < backup.sql` |
| MySQL | `mysqldump --single-transaction -u <user> -p <database> > backup.sql` | `mysql -u <user> -p <database> < backup.sql` |
| PostgreSQL | `pg_dump -Fc -U <user> <database> > backup.dump` | `pg_restore -U <user> -d <database> backup.dump` |
| SQL Server | `BACKUP DATABASE [<database>] TO DISK = '<file>'` | `RESTORE DATABASE [<database>] FROM DISK = '<file>'` |

En Windows PowerShell 5.1, `>` escribe el archivo con otra codificación: usa `--result-file=backup.sql` con MariaDB y MySQL, y `-f backup.dump` con PostgreSQL. Una base de datos administrada hace sus propias copias: mira cuántos días las guarda.

**Pruébalo una vez.** Restáuralo en tu computadora, arranca Tenshi con él y entra. Un respaldo que nadie restauró no es un respaldo.

**Si una versión nueva falla**, arranca otra vez la anterior. Las migraciones de Tenshi solo agregan tablas y columnas, así que normalmente sigue funcionando con ellas. Si no, restaura la copia que hiciste antes del cambio.

## `openapi.json` debe desplegarse

En producción Tenshi **nunca construye** el documento de la API: sirve el archivo que crea `npm run openapi` (o `npm run contract`). Súbelo al repositorio y asegúrate de que tu despliegue lo lleve junto a la aplicación. El `Dockerfile` lo copia. Con pm2 o con una copia manual, debes copiarlo tú. Sin él, `GET /openapi.json` responde 404 con una pista.

`GET /openapi.json` y `/docs` responden 404 en producción salvo que pongas `OPENAPI.PRODUCTION` en `"protected"` (entonces piden un token, la API key y el permiso `openapi.read`). Mira [OpenAPI, Postman y el cliente de TypeScript](modules/openapi-and-generator.md).

## HTTPS y un proxy inverso

Tenshi habla HTTP plano. Pon **un proxy inverso o un balanceador de carga** (Nginx, Caddy, un balanceador de la nube) delante para terminar TLS. En producción:

- Las credenciales viajan en encabezados, así que HTTPS no es opcional. Por ejemplo, el cliente de MCP envía las credenciales guardadas como un encabezado `Authorization` y **rechaza URL de servidor que no sean `https` en producción** ([guía de MCP](modules/mcp.md)). Las URL de redirección de OAuth y las URL de retorno de pagos también deben ser `https` o la guardia de arranque detiene el servidor.
- Dile a Tenshi que está detrás de un proxy con `SERVER.TRUST_PROXY` (un ajuste de Express: un número de saltos como `1`, `"loopback"`, o una lista de subredes). Sin eso, todos los visitantes parecen tener la IP del proxy, y el límite de peticiones los cuenta a todos juntos. Ponlo en el número exacto de proxies que tienes; un valor demasiado amplio deja que un visitante falsifique su IP con `X-Forwarded-For`.
- Pon en `SERVER.CORS.ALLOWED_ORIGINS` los orígenes reales de tu front-end (por ejemplo `["https://app.example.com"]`).
- Helmet agrega por defecto los encabezados de seguridad estándar (`SERVER.ENABLE_HELMET`). No lo apagues; agrega HSTS y los ajustes de TLS en el proxy.
- Reenvía los encabezados `Range` y `Upload-*` si usas el módulo de subidas (tus).

## Dominios propios de tus clientes

Solo si enciendes `TENANCY.CUSTOM_DOMAINS`: una empresa abre tu aplicación en `app.agency.com` ([qué es y qué necesita](modules/multi-tenant.md#39-dominio-propio)). Esos nombres no los conoces de antemano, así que el certificado de cada uno se emite la primera vez que alguien lo abre («a pedido»). Lo que lo emita debe **preguntarle primero a Tenshi**: sin esa pregunta, cualquiera podría apuntar mil nombres a tu servidor y gastar el límite de certificados que te da Let's Encrypt.

**Con Caddy** (gratis). Este archivo es todo lo que hace falta. En el ejemplo el front end está en el puerto 3001 y el backend en el 3000, en la misma máquina:

```caddyfile
{
    on_demand_tls {
        ask http://127.0.0.1:2080/
    }
}

# La pregunta de Caddy, con la API key que pide Tenshi. Solo esta máquina llega aquí.
http://127.0.0.1:2080 {
    bind 127.0.0.1
    rewrite * /public/tls/allowed
    reverse_proxy 127.0.0.1:3000 {
        header_up x-api-key {env.TENSHI_API_KEY}
    }
}

# Tus propios nombres
app.misaas.com {
    reverse_proxy 127.0.0.1:3001
}
api.misaas.com {
    reverse_proxy 127.0.0.1:3000
}

# Cualquier otro nombre: el dominio de un cliente, si Tenshi dice que sí
https:// {
    tls {
        on_demand
    }
    reverse_proxy 127.0.0.1:3001
}
```

1. Dale a Caddy la variable `TENSHI_API_KEY` en su servicio (el mismo valor de la API key del backend). Nunca escribas la llave en el archivo.
2. Crea `domains.misaas.com` en **tu** DNS, apuntando a este servidor: es el `TENANCY.CUSTOM_DOMAIN_TARGET` de tu configuración, y a donde apuntan tus clientes.
3. Abre los puertos 80 y 443. Let's Encrypt los usa para comprobar cada nombre.
4. Conserva la carpeta donde Caddy guarda sus certificados (un volumen en Docker): sin ella, cada reinicio los pide todos de nuevo.

Cómo funciona: alguien abre `https://app.agency.com`; Caddy no tiene certificado para ese nombre y pregunta `GET /public/tls/allowed?domain=app.agency.com`; Tenshi responde `200` (el dominio está comprobado y se aplica) y Caddy consigue el certificado en unos segundos, o `404` y la conexión se cierra. Las renovaciones son automáticas.

**Para comprobarlo:** `curl -I https://app.agency.com` responde tu front end, y `curl -I https://no-es-cliente.example.org` (un nombre que apunta a tu servidor y que ninguna empresa tiene) no conecta.

**Con Nginx** no hay certificados a pedido: pon Caddy delante, o usa una de estas dos. **Con Cloudflare for SaaS** («custom hostnames») o **con Vercel** (los dominios de un proyecto), cada dominio se agrega con una llamada a su API. Tenshi no la hace: escucha el evento `organization.domain_verified` para agregar el dominio, y `organization.domain_failed` y `organization.updated` (el cambio `branding.custom_domain`) para quitar el anterior. Cuál elegir está en [multi-tenant 3.9](modules/multi-tenant.md#39-dominio-propio).

El front end recibe la visita con el nombre del cliente en el encabezado `Host` (los tres lo conservan) y pregunta `GET /public/branding/by-domain?host=` para saber la marca. El backend no necesita nada en `SERVER.CORS.ALLOWED_ORIGINS` mientras el front end lo llame desde su servidor, como hace Tenshi Frontend. Un front end que llama a la API desde el navegador no funciona en estos dominios: la lista no los conoce, y el navegador rechaza la llamada.

## Health, ready y apagado ordenado

Dos rutas públicas (sin token, sin API key, montadas antes del límite de peticiones y del modo de mantenimiento):

| Ruta | Respuesta | Úsala como |
|------|-----------|------------|
| `GET /health` | `200 {"status":"ok"}` mientras el proceso corre. No toca la base de datos. | sonda de vida (liveness): "reiníciame si esto falla" |
| `GET /ready` | `200 {"status":"ready","checks":{"database":"up"}}` cuando la base de datos responde (tiempo límite de 2 s). `503 {"status":"unavailable",...}` cuando no responde. `503 {"status":"shutting_down",...}` mientras el proceso se cierra. | sonda de disponibilidad (readiness): "envíame tráfico solo si esto da 200" |

El `Dockerfile` tiene un `HEALTHCHECK` que llama a `/health` cada 30 segundos.

**Apagado ordenado** (`tenshi/utils/GracefulShutdown.ts`). Con `SIGINT`/`SIGTERM` (o un mensaje de pm2 en Windows), un proceso:

1. deja de programar trabajos;
2. hace que `/ready` responda 503 y deja de aceptar conexiones, para que el balanceador mueva el tráfico a otra parte;
3. deja terminar las peticiones en curso y cierra las conexiones keep-alive inactivas;
4. espera a los trabajos en ejecución, cierra el pool de la base de datos y termina.

Termina de todos modos después de `SERVER.SHUTDOWN_TIMEOUT_MS` (por defecto 15 s). El supervisor espera un poco más antes de matarlo: 20 s (`kill_timeout` en `ecosystem.config.js`, `stopTimeoutMs` en el clúster nativo). Si usas Kubernetes, pon `terminationGracePeriodSeconds` por encima de 20.

Una **recarga** inicia un proceso nuevo, espera su mensaje `ready` (que envía cuando ya está escuchando, en `src/server.ts`) y solo entonces le pide al viejo que termine. Por eso la recarga no tiene tiempo de caída.

## Estado compartido con varios procesos

Cada proceso tiene su propia memoria. Todo lo que deba ser **igual para todos los procesos** tiene que vivir fuera de la memoria de un solo proceso:

| Qué | Clave | Por defecto | En un clúster |
|-----|-------|-------------|---------------|
| Cierre de sesión y revocación de sesiones | `JWT.REVOCATION_STORE` | `"database"` | deja `"database"`. Con `"memory"`, un cierre de sesión lo vería un solo proceso. |
| Contadores del límite de peticiones | `SERVER.RATE_LIMIT.STORE` | `"memory"` | pon `"database"` (tabla `tenshi_rate_limits`) para que el límite se comparta. |
| Caché | `CACHE.DRIVER` | `"memory"` | pon `"redis"` con `TENSHI_REDIS_URL` (necesita el paquete opcional `ioredis`) para que los procesos compartan una sola caché. La guía de caché explica las marcas de invalidación entre procesos. |
| Trabajos programados | `NODE_APP_INSTANCE` | lo define el clúster | corren solo en la instancia 0. |
| Cambios de configuración | `SERVER.CONFIG_HOT_RELOAD` | `true` | cada proceso recarga el archivo por sí mismo (las claves que necesitan reinicio están en la lista de [Configuración](CONFIGURATION.md#recarga-en-caliente)). |

Mira [Caché](modules/cache.md) para Redis y [Cola y trabajos](modules/queue-and-jobs.md) para los trabajos.

### Varias copias de la web o del backend

- **Refresh tokens.** No hace falta Redis. La sesión vive en la base de datos, así que dos copias de la web (o dos máquinas) que refrescan el mismo token a la vez reciben el mismo sucesor durante `JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS` (10 por defecto); después, un reuso cierra la sesión. Es la misma idea del *Rotation Overlap Period* de Auth0 y del *Grace period for token rotation* de Okta ([Autenticación](modules/auth.md#varias-copias-de-la-web-o-del-backend)). Deja `JWT.REVOCATION_STORE` en `"database"`.
- **Trabajos programados.** Cada máquina los programa; corre el primer proceso de cada una, y un candado en la base deja que solo una máquina corra un job a la vez, en todos los motores ([Cola y trabajos](modules/queue-and-jobs.md#32-dos-máquinas-una-sola-corrida)).
- **Caché y límites de peticiones.** Redis para la caché y `"database"` para los límites, como en la tabla de arriba.

## El CI de GitHub

`.github/workflows/ci.yml` corre solo en los runners de GitHub. No lee nada de la cuenta del dueño: las únicas credenciales las inventa el propio trabajo (`.github/scripts`) y mueren con él. Quien clona el repositorio no ejecuta nada de esto.

| Trabajo | Qué hace |
|---|---|
| `test` (Node 22, 24 y 26) | Un servicio MariaDB 11.8 cuyo root no tiene contraseña, y un usuario de base de datos con una contraseña **generada** (`ci-db-user.js`); `npm ci`, `typecheck`, `lint`, `npm audit`, `npm run contract -- --check` (el OpenAPI, la colección de Postman y el cliente están al día), `build`, y luego unit, integration y e2e (toda la suite, con los recorridos) contra la base. |
| `configurations` | Reemplaza `tenshi-config.json` por cuatro muy distintos (`ci-configs.js`: en español y sin empresas, el más pequeño, todo encendido, todas las llaves en `.env`) y corre las pruebas unitarias con cada uno. Con el primero, también integration y e2e: [las pruebas no dependen de tu configuración](TESTING.md#la-configuración-de-las-pruebas). |
| `engines` (PostgreSQL y SQL Server) | Un servidor de cada motor con contraseñas **generadas** (`ci-engine.js`); `npm run test:setup` en dos bases nuevas, `npm run doctor` y el grupo corto de pruebas de `npm run test:engines`. |
| `dco` (pull requests) | Cada commit lleva una línea `Signed-off-by` (`.github/scripts/check-dco.js`, solo usa `git`). Mira [CONTRIBUTING](../../CONTRIBUTING.md#sign-your-commits-dco). |
| `docker` | `docker build`; configuración de producción con secretos **generados** (`ci-env.js`; la guardia de arranque sigue rechazando valores de desarrollo); `config check` con las reglas de producción dentro de la imagen; `npm run setup:prod` dentro de la imagen; el contenedor arranca; `/health` y `/ready` deben responder 200; y **newman** corre las peticiones de la colección de Postman que llevan aserciones (los chequeos de salud, el login del super admin y una llamada autenticada). |

La colección de Postman se genera desde el OpenAPI, así que sus aserciones viven en `automation/postman-scenarios.json` (`npm run contract` las escribe). Las demás carpetas de la colección cambian datos a propósito y algunas necesitan módulos apagados por defecto: una persona las corre con el Collection Runner. El workflow no se puede ejecutar en tu máquina; los scripts que llama sí (`node .github/scripts/ci-env.js ci.env`).

## El script `deploy-prod.sh`

`deploy-prod.sh` es un ejemplo pequeño para **un solo host con Docker** ([camino A](#camino-a-docker)). Usa `TENSHI_ENV` (`prod` por defecto; `TENSHI_ENV=staging ./deploy-prod.sh` despliega el archivo de staging) y hace cinco cosas:

1. se detiene si falta `./tenshi-config.<entorno>.json`;
2. construye la imagen `tenshi-backend`;
3. ejecuta `config check` dentro de la imagen, con los mismos archivos y variables, y se detiene si falla;
4. elimina el contenedor viejo `tenshi-backend-app`;
5. ejecuta el nuevo en el puerto 3000, en la red `tenshi`, con `--restart unless-stopped`, el volumen `tenshi-files` para los archivos de tus usuarios, la configuración montada en **solo lectura**, `TENSHI_ENV` definido, y `./.env.production` como `--env-file` cuando existe.

**No** ejecuta migraciones, no hace copias de seguridad ni descarga código: agrégalo a tu propio pipeline. Como elimina el contenedor viejo antes de que el nuevo esté listo, tiene una caída corta; para cero caída usa la recarga del clúster (o un orquestador). Toma el archivo como un punto de partida, no como un proceso de publicación terminado.

## Lista de revisión para producción

Antes del primer despliegue:

- [ ] `npm run typecheck`, `npm run lint`, `npm run build` y las pruebas pasan (CI lo hace: `.github/workflows/ci.yml`, Node 22, 24 y 26, MariaDB 11.8).
- [ ] `npm audit --audit-level=high` sale limpio (CI lo ejecuta).
- [ ] `npm run tenshi config check -- --env=prod` (o `config:check:prod` en el servidor) pasa en tu pipeline.
- [ ] El archivo del entorno (`tenshi-config.prod.json`) está en git **sin secretos**; los secretos están en `.env` o en variables `TENSHI_*` **solo en el servidor**, y no en git ni en la imagen.
- [ ] Todos los secretos son aleatorios, de al menos 32 caracteres y distintos en cada entorno.
- [ ] `SERVER.IS_DEBUGGING` y `DB.SYNCHRONIZE` son `false`.
- [ ] `SERVER.CORS.ALLOWED_ORIGINS` lista tus front-ends; `SERVER.TRUST_PROXY` coincide con tus proxies.
- [ ] TLS se termina delante de la aplicación; las URL de OAuth, pagos y MCP usan `https`.
- [ ] Con `TENANCY.CUSTOM_DOMAINS`: `CUSTOM_DOMAIN_TARGET` existe en tu DNS, el proxy pregunta `GET /public/tls/allowed` antes de cada certificado, y el planificador corre (el job `tenshi:custom-domains`).
- [ ] Las copias de seguridad de la base de datos corren y se probó una restauración al menos una vez.
- [ ] `openapi.json` está regenerado (`npm run contract`) y se despliega.
- [ ] Las migraciones se ejecutaron (`npm run migration:status:prod` no muestra ninguna pendiente).
- [ ] Clúster: `TENSHI_INSTANCES` definido; almacén del límite de peticiones `database`; caché `redis`.
- [ ] `/health` es la sonda de vida y `/ready` la sonda de disponibilidad.
- [ ] Los logs se recogen en algún lugar (la imagen de Docker escribe en `/app/build/logs`, que es del usuario `node`) y las llaves de cifrado tienen copia de seguridad.

## Pruébalo tú

1. Compila e inicia dos procesos sin Docker (necesitas una base de datos de desarrollo; usa los valores de [Primeros pasos](GETTING-STARTED.md)):

   ```bash
   npm run build
   TENSHI_INSTANCES=2 npm run start:cluster
   ```

   Deberías ver `[tenshi-cluster] pm2 not found in the PATH: native Node cluster with 2 workers` (o `using pm2` si lo instalaste), y luego `every worker is ready`.

2. En una segunda terminal comprueba las sondas y el clúster:

   ```bash
   curl http://localhost:3000/health
   curl http://localhost:3000/ready
   npm run cluster:status
   ```

3. Recarga sin caída (Linux o macOS): ejecuta `npm run cluster:reload` mientras un ciclo de llamadas `curl` a `/health` corre en otra terminal. Ninguna llamada debería fallar.

4. Presiona `Ctrl+C` en la primera terminal y mira cómo los «workers» terminan en orden.

5. Fuerza la guardia de arranque: ejecuta `NODE_ENV=production npm start` con solo el `tenshi-config.json` que está en git y lee el error. Lista las claves, no los valores.

---
**Anterior:** [Configuración](CONFIGURATION.md) · **Siguiente:** [Seguridad](SECURITY.md) · **Índice:** [Índice de la documentación](README.md)
