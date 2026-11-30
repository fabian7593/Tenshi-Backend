# 0008. Los módulos como única fuente de verdad

> English: [docs/en/adr/0008-modules-as-single-source-of-truth.md](../../en/adr/0008-modules-as-single-source-of-truth.md)

**Estado:** aceptada

## Contexto

Las primeras versiones de 2.0 activaban las funciones con interruptores dispersos (`AI.ENABLED`, `OAUTH.ENABLED`, `PAYMENTS.ENABLED`, `WEBHOOKS.ENABLED`, `QUEUE.ENABLED`, `VECTOR.ENABLED`), y cada función registraba sus rutas, entidades, migraciones, trabajos («jobs») y permisos en archivos distintos. Una función podía estar «activa» en un lugar y faltar en otro.

## Decisión

- Una función es **un módulo**, declarado una sola vez con `defineModule`: rutas, entidades, migraciones (una carpeta por módulo), trabajos, manejadores de cola, suscriptores, manejadores de privacidad, permisos (con `grantTo`), tipos UDC, acciones auditadas, entidades de tenant, `dependsOn` y herramientas MCP.
- `MODULES` en la configuración es el **único interruptor**. Los viejos interruptores `*.ENABLED` desaparecieron; un archivo antiguo que todavía tenga uno se lee como alias, con una advertencia de obsolescencia. Los módulos del núcleo (config, health, auth, users, roles, logs, audit, privacy) siempre están activos.
- **Instalado no es lo mismo que activado.** Las tablas de un módulo existen solo si estaba activo (o instalado) cuando se inició la conexión. Desactivarlo conserva los datos; borrar los datos es un comando aparte y confirmado (`module purge`). Los detalles están en [Módulos y el generador](../core/modules-and-generator.md).
- El registro hace cumplir `dependsOn` al arrancar y en la recarga en caliente (un módulo que otro módulo activo necesita no se puede desactivar).
- La composición de la aplicación es un solo archivo, `src/appModules.ts`, que leen la aplicación, los CLIs y las pruebas.

## Alternativas consideradas

- **Mantener los interruptores por función.** Se desalinean de lo que está instalado y entre sí.
- **Descubrir los módulos escaneando carpetas.** Es implícito, lento e imposible de tipar o de ordenar.
- **Un sistema de paquetes de plugins.** Más infraestructura de la que hoy necesita un framework al estilo monorepo.

## Consecuencias

- Añadir una función significa escribir (o generar) un `defineModule` y una línea en `APP_MODULES`.
- Un módulo debe escribirse con cuidado para el estado apagado: sus suscriptores, trabajos y rutas deben tolerar estar inactivos.
- Algunas configuraciones por proceso se quedan fuera de `MODULES` a propósito (`JOBS.ENABLED`, `AUDIT.ENABLED`).

## Guías y pruebas relacionadas

- [Módulos y el generador](../core/modules-and-generator.md), [Arquitectura](../ARCHITECTURE.md#4-registro-de-módulos-y-secuencia-de-arranque), [Configuración](../CONFIGURATION.md)
- `test/unit/ModuleRegistry.test.ts`, `test/integration/Modules.test.ts`, `test/e2e/HotReload.e2e.test.ts`
