# 0015. Invalidación entre procesos con version stamps

> English: [docs/en/adr/0015-cross-process-invalidation-stamps.md](../../en/adr/0015-cross-process-invalidation-stamps.md)

**Estado:** aceptada

## Contexto

Un clúster ejecuta varios procesos. Los permisos, los planes y las sesiones revocadas se guardan en caché de memoria en cada proceso. Cuando un administrador cambia un rol o un usuario cierra sesión en todas partes, los otros procesos deben enterarse rápido. Usar un broker de mensajes añadiría un servicio nuevo a cada despliegue.

## Decisión

- Una tabla, **`tenshi_cache_versions`**, guarda un **stamp** (marca de versión) por nombre (`permissions`, `sessions`, `plans`, `cache:<namespace>`). La API es `refreshStamps / stampOf / bumpStamp`.
- El proceso que cambia los datos llama a `bumpStamp` **dentro de la transacción** e invalida su propia caché **después del commit** (efecto inmediato en ese proceso). Los demás procesos ven el stamp nuevo cuando lo leen y descartan su caché.
- **Sesiones:** para que una revocación sea efectiva en todo el clúster de inmediato, cada petición autenticada lee los stamps en **una sola consulta por llave primaria**. Si el stamp de sesiones cambió, se vacían las cachés de «no revocado». El costo es **una consulta extra por petición autenticada** (antes, con la caché caliente, no había ninguna). A cambio, el logout, el logout de todas las sesiones, el cierre de sesiones y un cambio de rol se ven al instante en todos los procesos (antes, hasta 5 segundos).
- Los stamps de permisos y planes se comprueban como máximo cada pocos segundos (`CACHE.STAMP_CHECK_SECONDS`, `PLANS.CACHE_CHECK_SECONDS`).
- Con el driver de Redis, los espacios de nombres compartidos no comparan stamps, porque el almacén ya es compartido.

## Alternativas consideradas

- **Un broker o pub/sub de Redis para invalidar.** Es rápido, pero obliga a tener otro servicio en cada instalación; la tabla de stamps funciona solo con la base de datos y con clústeres de pm2 o nativos.
- **Solo TTL cortos.** Es simple, pero un token revocado seguiría funcionando durante el TTL.
- **Sin caché para los permisos.** Es correcto, pero añade una consulta por petición en cada comprobación de permisos.

## Consecuencias

- Una pequeña lectura indexada por cada petición autenticada.
- El mecanismo está detrás de una API pequeña, así que un broker podría reemplazarlo después sin tocar a quienes lo llaman.
- Un cambio puede verse con un retraso igual al intervalo de comprobación en las cachés que no son de sesiones.

## Guías y pruebas relacionadas

- [Caché](../modules/cache.md), [Roles y permisos](../modules/roles-and-permissions.md), [Autenticación y OAuth](../modules/auth.md), [ADR 0010](0010-cache-store-abstraction.md)
- `test/integration/RbacAndSessions.test.ts`, `test/e2e/RbacSessions.e2e.test.ts`, `test/integration/Cache.test.ts`
