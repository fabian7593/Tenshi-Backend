# 0016. Clúster nativo de Node; pm2 es opcional

> English: [docs/en/adr/0016-native-cluster-pm2-optional.md](../../en/adr/0016-native-cluster-pm2-optional.md)

**Estado:** aceptada

## Contexto

En producción se ejecutan varios procesos que comparten un puerto (para usar todas las CPU y para recargar sin tiempo de caída). La herramienta habitual es **pm2**, que Tenshi usaba. Pero pm2 tiene licencia **AGPL-3.0** y Tenshi es **Apache-2.0**. Incluir pm2 como dependencia directa de un framework Apache-2.0 es un problema de licencia para las empresas que lo adoptan, aunque corra como un programa aparte.

## Decisión

- `pm2` **no es una dependencia** de Tenshi. Se quitó de `package.json` y del lockfile (nada lo importaba).
- `scripts/cluster.js` busca `pm2` (y `pm2-runtime`) en el **PATH**. Si lo encuentra (alguien lo instaló de forma global con `npm i -g pm2`), lo usa con `ecosystem.config.js`. Si no, arranca el **clúster nativo** (`scripts/native-cluster.js`), construido sobre el módulo `cluster` de Node y sin dependencias.
- Clúster nativo: `TENSHI_INSTANCES` «workers» (por defecto 2, como máximo el número de CPU), cada uno con `NODE_APP_INSTANCE` de 0 a N-1 (el primero ejecuta los trabajos de cron); un «worker» que muere se reinicia con esperas crecientes y el supervisor se rinde después de 5 fallos en menos de 5 segundos; **apagado ordenado** (SIGTERM, o un mensaje `shutdown` en Windows, y SIGKILL tras el timeout); **recarga progresiva** de un «worker» a la vez en Linux y macOS (SIGUSR2; no en Windows). `TENSHI_CLUSTER_MODE=native` lo fuerza.
- Sin pm2, el clúster nativo corre en **primer plano** (sin daemon). Bajo Docker o systemd eso es lo que se quiere; para un servicio en segundo plano usa systemd.
- La imagen de Docker tiene `ARG WITH_PM2=true` (instala pm2 de forma global). `--build-arg WITH_PM2=false` produce una imagen sin pm2 que corre el clúster nativo. El comando por defecto es `node scripts/cluster.js runtime`, que ahora ejecuta 2 procesos por defecto (`TENSHI_INSTANCES=1` para uno solo).

## Alternativas consideradas

- **Mantener pm2 como dependencia.** Es lo más simple, pero lleva la duda de la AGPL a cada quien que adopte Tenshi.
- **Solo el clúster nativo.** Quita la posibilidad de elegir; algunos equipos ya estandarizan en pm2.
- **Solo Docker/Kubernetes (un proceso por contenedor).** Es válido y sigue siendo posible con `TENSHI_INSTANCES=1`, pero no todos despliegan así.

## Consecuencias

- Sin sorpresas de licencia en `npm ci`; la elección de pm2 le toca a quien despliega.
- El modo nativo tiene menos funciones (sin daemon, sin recarga en Windows). Los comandos `cluster:status`, `cluster:stop` y `cluster:reload` explican lo que pasa cuando falta pm2.
- La imagen de Docker no se construyó en el entorno de desarrollo de este cambio; constrúyela una vez en tu CI.

## Guías y pruebas relacionadas

- [Despliegue](../DEPLOYMENT.md), [Configuración](../CONFIGURATION.md), [Cola y trabajos](../modules/queue-and-jobs.md)
- `test/unit/NativeCluster.test.ts` (`the native cluster`, `scripts/cluster.js: pm2 when it is installed, the native cluster when it is not`), `scripts/cluster.js`, `scripts/native-cluster.js`
