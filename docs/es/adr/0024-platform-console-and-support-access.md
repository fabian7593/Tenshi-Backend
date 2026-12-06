# 0024. La consola de plataforma: suspender con un estado, y visitas de soporte que no son membresías

> English: [docs/en/adr/0024-platform-console-and-support-access.md](../../en/adr/0024-platform-console-and-support-access.md)

**Estado:** aceptada

## Contexto

En modo `multi` la plataforma (el super admin) necesita actuar sobre las empresas de una app: corregir un nombre, detener una empresa que no paga o abusa del servicio, y mirar dentro para responder un ticket de soporte. Antes de 2.1 la plataforma solo podía cerrar una empresa (sin vuelta atrás) y podía entrar a cualquiera "cambiando" a ella, lo que se comportaba como un miembro y solo se auditaba como un cambio. Surgieron tres preguntas: cómo detener una empresa sin perder nada, cómo puede mirar dentro una persona de la plataforma sin volverse miembro, y quién decide cuánto puede hacer.

## Decisión

- **Suspender es un estado, no una bandera.** `organizations.status` es `active`, `suspended` o `closed`, con `suspended_at`, `suspended_reason` y `suspended_by`. Una columna responde todas las preguntas ("¿alguien puede entrar?") y la lista filtra por ella (`?status=suspended`). Suspender es reversible y no borra nada; cerrar sigue siendo la acción sin vuelta atrás.
- **Suspender termina las sesiones al instante y un guardia lo respalda.** Todas las sesiones de la empresa se cierran en la misma transacción (la revocación de tokens que ya existía hace el resto), el cambio de empresa y el inicio de sesión la saltan, y la puerta de la petición responde `403 organization_suspended` para un token que se coló (otro proceso, un token firmado en el mismo segundo). El estado se lee como mucho cada cinco segundos por proceso y el proceso que lo cambia lo olvida al instante.
- **El cobro se pausa con una marca en la suscripción (`paused_at`), y los jobs saltan las filas marcadas.** Al reactivar se corren las fechas por el tiempo pausado, así una empresa nunca paga días que no pudo usar. La alternativa de editar las fechas mientras está suspendida habría tocado las filas de todos los jobs; una columna que admite nulo y un `IS NULL` en cada consulta es más pequeño y fácil de leer.
- **Una visita de soporte es una sesión con una marca, no una membresía.** El token de una visita lleva la marca `sup` (modo, id de la visita, hora de fin) y el rol de dueño de la empresa. No se agrega ninguna fila a `organization_members`: no se usa un puesto, la persona nunca aparece en la lista de miembros y ninguna invitación o baja la alcanza. La visita tiene su propia tabla (`organization_support_visits`) que la empresa puede leer, así el dueño sabe quién entró, por qué y cuándo (el nombre, nunca el correo).
- **Lo que puede hacer una visita es configuración del despliegue, nunca una pantalla.** `TENANCY.SUPPORT_ACCESS` (`off`, `read`, `write`) y `TENANCY.SUPPORT_SESSION_MINUTES` se leen de `tenshi-config.json` o del entorno. Ninguna ruta los cambia, así que una cuenta de super admin robada no puede ampliar su propio acceso. `read` es el valor por defecto. En modo `write` una visita puede hacer lo que hace el dueño salvo entregar la empresa y cerrarla (`organization.transfer`, `organization.close`), y cada cambio queda auditado con `via: "support"` y el id de la visita.
- **Los permisos son permisos normales de alcance de plataforma.** `organization.suspend` y `organization.support_access` se declaran en el módulo y no se dan a ningún rol, así que solo el super admin (que lo tiene todo) los tiene.
- **Una sola visita abierta por persona, y las visitas terminan por todo lo que las vuelve incorrectas:** su hora, la persona que las termina, el cambio de empresa, y que la empresa se suspenda o se cierre.

## Alternativas consideradas

- **Un booleano "suspendida" junto a `status`.** Dos columnas que pueden contradecirse (`closed` y suspendida a la vez). Un solo estado no puede.
- **Soporte como membresía oculta.** Reutiliza todas las comprobaciones de permisos, pero ocupa un puesto, aparece en la lista de miembros, el dueño la puede quitar y no deja rastro de por qué estuvo la persona. Una visita con motivo y hora de fin es lo que piden los contratos de privacidad.
- **Dejar que el super admin elija el modo en la petición.** Lo más flexible, y justo lo que usaría una cuenta robada. El modo viene del despliegue para que ampliarlo exija acceso a los servidores, no a una cuenta.
- **Pausar el cobro cancelando y creando de nuevo la suscripción.** Pierde el historial y el período pagado. Una marca en la misma fila conserva ambos.

## Consecuencias

- Se puede detener y reiniciar una empresa sin perder datos, y se le dice al dueño por qué (correo con el motivo).
- La privacidad de los clientes es una decisión del despliegue: `off` para contratos donde nadie de la plataforma puede entrar, `read` para un SaaS público, `write` para un equipo pequeño y de confianza. La decisión está en la documentación como un "¿Cuál elijo?".
- Toda petición de una empresa suspendida o de una visita pasa una comprobación en la puerta (una búsqueda por clave primaria, en caché cinco segundos, solo en modo `multi`).
- Una suscripción que maneja un proveedor externo sigue cobrándola ese proveedor: Tenshi pausa sus propios jobs y no llama al proveedor (cerrar una empresa tampoco). Un proyecto que usa ese proveedor decide si detiene el cobro allá.
- Migraciones nuevas: `OrganizationConsole` (estado, columnas y la tabla de visitas) y `SubscriptionPause` (`subscriptions.paused_at`).
