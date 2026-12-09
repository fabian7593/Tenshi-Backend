# 0031. Ajuste al plan: bloquear una bajada voluntaria, pausar al cancelar o vencer

> English: [0031-plan-fit-block-voluntary-downgrade-pause-on-cancel.md](../../en/adr/0031-plan-fit-block-voluntary-downgrade-pause-on-cancel.md)

**Estado:** aceptada

## Contexto

Dos límites de plan cuentan lo que existe ahora, no una cuota de un periodo: `members` (los asientos de una empresa: miembros activos más invitaciones pendientes) y `client_workspaces` (los espacios de clientes de una agencia). Hasta la 2.1p solo se revisaban al **agregar** algo: invitar a la undécima persona en un plan de diez respondía `402`. Nadie los miraba cuando el plan mismo **se achicaba**. Una empresa con diez personas que pasaba a un plan de dos se quedaba con las diez, y una agencia con tres espacios se quedaba con los tres en un plan de uno: el límite decía una cosa y el producto hacía otra, y cada pantalla posterior («2 de 2 asientos») mentía.

Un plan se achica de dos maneras muy distintas. El dueño lo **elige** (un plan más chico, una bajada programada para el fin del periodo) o pasa **sin elección** (una cancelación, un vencimiento, una renovación que falló del todo, la plataforma que cambia el plan). La respuesta no puede ser la misma: la primera puede esperar al dueño, la segunda no.

## Decisión

- **Un cambio voluntario a un plan que no cabe se rechaza.** `POST /me/subscription`, `POST /me/subscription/change` y una bajada programada para el fin del periodo responden `409 plan_over_limit` con `data.over` (`[{ metric, limit, used, members?, invitations? }]`). El dueño ajusta antes, y `GET /me/subscription/fit?plan_code=` y la cotización (`over`) se lo dicen a la pantalla antes del clic. El mismo contador responde los tres.
- **Una bajada sin elección nunca se rechaza, y lo que no cabe queda en pausa, nunca se borra.** Una sola pasada central (`reconcilePlanFit`, idempotente, después de cada evento de suscripción) recorta en un orden fijo: las invitaciones pendientes (la más nueva primero), después los miembros (el último que entró primero, nunca un dueño: `suspended_reason: "plan_limit"`), después los espacios de clientes de una agencia (el más nuevo primero: `paused_reason: "plan_limit"`; nadie entra, no cuentan y sus datos quedan).
- **Lo que pausó el plan vuelve solo; lo que pausó una persona, no.** Cuando el plan crece, la pasada devuelve lo que pausó (lo último pausado primero, hasta donde quepa). Una suspensión o una pausa hecha por una persona (`suspended_reason: null`, `paused_reason: "manual"`) solo vuelve a mano.
- **El dueño puede elegir qué queda.** Suspender o quitar personas, cancelar invitaciones, pausar un espacio y reanudar otro (`POST /organization/clients/:id/pause|resume`), entregar un espacio en pausa (eso lo reactiva) o cerrarlo. La pasada solo toca lo que todavía sobra.
- **Cancelar nunca se bloquea.** La cancelación pasa primero; el ajuste se aplica después.
- **Se le avisa a la gente.** Quienes pagan reciben `PLAN_FIT_PAUSED` (qué quedó en pausa y cómo recuperarlo) y cada miembro suspendido `PLAN_FIT_MEMBER_PAUSED`, en su idioma, en la app y por correo, después del commit.
- **Billing sigue independiente.** El módulo dueño de las filas registra cómo contarlas (`registerPlanFit`); la pasada vive en el módulo organizations y escucha los eventos de suscripción, así billing nunca lo importa.

Es el estándar: Vercel y Atlassian piden ajustar antes de un plan más chico; Buffer te deja elegir qué canales quedan y Zapier apaga lo que pasa del límite, y ninguno borra.

## Alternativas consideradas

- **Borrar lo que sobra.** Simple e imperdonable: una tarjeta vencida borraría el trabajo de un cliente, y el plan que vuelve un día después no lo puede recuperar.
- **Solo lectura.** Cada módulo necesitaría un segundo modo («puedes ver pero no escribir»), cada ruta nueva tendría que recordarlo, y la gente de más seguiría ocupando los asientos. Es una superficie mucho mayor para el mismo fin.
- **Bloquear la cancelación hasta que el cliente limpie.** Un patrón oscuro que varios países prohíben, y el cliente se va más enojado. Una cancelación siempre debe pasar.
- **Dejar que el plan se achique y no hacer nada.** Lo que teníamos: el límite y el producto no coinciden, y cada pantalla que muestra los asientos miente.
- **Pausar al azar o por nombre.** El más nuevo primero es predecible y protege lo que la empresa construyó primero; el dueño nunca se toca, así la empresa siempre tiene a alguien que lo pueda arreglar.

## Consecuencias

- Las columnas nuevas `organizations.paused_at`, `organizations.paused_reason`, `organization_members.suspended_reason` y `organization_members.suspended_at` (migración `PlanFitPause`, nada existente cambia).
- Todo lugar que decide quién entra a una empresa lee la pausa (`effectiveMembershipIn`, el cambio de empresa, el login); una sesión dentro de un espacio que se pausa termina (`401 workspace_paused` al refrescar) y entrar a uno responde `409 workspace_paused`.
- Un cambio que eligió el dueño y que no cabe cuesta un paso más (ajustar y después cambiar); la pantalla de planes debería llamar a `fit` primero.
- La pasada es idempotente y se puede volver a llamar cuando sea (un trabajo programado, una acción de soporte) con el mismo resultado.
- Un espacio en pausa sigue existiendo: se puede entregar, su agencia lo puede cerrar o se reanuda cuando hay espacio; sus datos se guardan mientras exista la empresa.
