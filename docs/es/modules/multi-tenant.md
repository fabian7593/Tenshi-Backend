# Multi-tenant (organizaciones)

> **Módulos cubiertos:** `organizations`
> **Nivel:** avanzado  ·  **Tiempo de lectura:** 19 min
> English: [original](../../en/modules/multi-tenant.md)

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

Una **organización** (tenant) es un cliente de tu app que nunca debe ver los datos de otro: una empresa, una escuela, un equipo. En Tenshi cada tenant es una fila de organización. En modo `single` (el valor por defecto) la app tiene una sola organización y funciona como siempre. En modo `multi` una persona puede pertenecer a varias organizaciones, **trabaja dentro de una a la vez**, y cada fila de una tabla de tenant se filtra por esa organización.

La gracia del módulo es que **no** agregas `WHERE tenant_id = ?` a mano en cada consulta: lo hace el repositorio, y cuando no puede saber la organización **se niega** (falla cerrado, «fail closed»).

## 2. Un ejemplo pequeño y completo

El modo se elige en `tenshi-config.json` (`TENANCY.MODE`, `"single"` o `"multi"`). Los ejemplos de abajo corren en `multi`.

**Paso 1. Crea una organización.** Cualquier usuario puede; quien la crea se convierte en su **dueño** («owner»).

```bash
curl -X POST http://localhost:3000/organization/add \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "name": "Example Bakery" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": "52a8713a-14e3-41fe-817f-1570202c51af",
    "name": "Example Bakery",
    "status": "active",
    "created_by": "e49b7dad-9e37-408f-a4e0-6e0cdb04c53f",
    "closed_date": null,
    "created_date": "2026-11-30T00:11:18.000Z",
    "updated_date": "2026-11-30T00:11:18.000Z"
  },
  "info": "Organization created: you are its owner (enter it with POST /me/organization)"
}
```

`GET /me/organizations` lista a cuáles pertenezco. `current: false` significa que todavía no hay ningún token mío trabajando dentro de ella:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": [
    { "organization_id": "52a8713a-14e3-41fe-817f-1570202c51af", "name": "Example Bakery",
      "role_code": "org_owner", "role_name": "Company owner", "last_used_at": null, "current": false,
      "status": "active", "suspended_reason": null }
  ],
  "info": "Your organizations"
}
```

Muestra `role_name` (el nombre del rol tal como lo ve esa empresa, incluidos sus roles propios), nunca `role_code`: un
código como `org_owner` o `CUSTOMER` no le dice nada a una persona. Es `null` solo cuando el rol ya no existe.

Una empresa que te suspendió no está en la lista. Para decirle a una persona por qué no puede entrar, pide `?on_hold=true`: esas
empresas llegan al final con `on_hold: true` (entrar a una sigue respondiendo `403 not_member`).

**Paso 2. Entra en ella.** La respuesta trae **tokens nuevos**; los viejos se cierran.

```bash
curl -X POST http://localhost:3000/me/organization \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "organization_id": "52a8713a-14e3-41fe-817f-1570202c51af" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "access_token": "<access-token>",
    "refresh_token": "<refresh-token>",
    "screens_access": ["ORGANIZATIONS", "PRODUCTS"],
    "organization_id": "52a8713a-14e3-41fe-817f-1570202c51af",
    "organization_role": "org_owner"
  },
  "info": "You are working in this organization now: use the new tokens"
}
```

El nuevo token de acceso lleva la organización y el rol **dentro**:

```json
{ "id": "e49b7dad-9e37-408f-a4e0-6e0cdb04c53f", "email": "ownerA@example.com", "role": "CUSTOMER",
  "sid": "8b951cff-8c9e-43d0-900f-737aa811de55",
  "org": "52a8713a-14e3-41fe-817f-1570202c51af", "org_role": "org_owner", "iat": 1795997479, "exp": 1796027479 }
```

`role` sigue siendo el rol de la plataforma; `org_role` es el rol dentro de la panadería. El `GET /me/permissions` de este token responde con los permisos de `org_owner` (nivel 70).

**Paso 3. Los datos están aislados.** La suite de pruebas declara una pequeña tabla de tenant (`test_tenant_note`, un «fixture» que solo existe en las pruebas; tus propias tablas se declaran como se muestra en la sección 3). El dueño de la panadería crea una nota e **intenta escribirla para otra organización** enviando `tenant_id` en el cuerpo:

```bash
curl -X POST http://localhost:3000/test_tenant_note/add ... \
  -d '{ "code": "a1", "title": "Invoice 1", "tenant_id": "<id-of-another-organization>" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 125, "code": "a1", "title": "Invoice 1",
    "tenant_id": "52a8713a-14e3-41fe-817f-1570202c51af",
    "user_id": "e49b7dad-9e37-408f-a4e0-6e0cdb04c53f"
  },
  "info": "Insert Entry Successful"
}
```

El `tenant_id` del cuerpo fue **ignorado**: la fila recibió la organización del token. Ahora el dueño de otra organización (Globex) pide esa nota por su id. **No se encuentra** (404, nunca 403, para que la respuesta ni siquiera confirme que la fila existe), y su propia lista está vacía:

```json
{ "status": { "id": 8, "message": "Not Found", "http_code": 404 }, "data": null, "info": "Entry doesn't exists" }
```

Una persona que **no** ha entrado en ninguna organización no puede leer filas de tenant en absoluto:

```json
{ "status": { "id": 9, "message": "Forbidden", "http_code": 403 }, "data": null,
  "info": "These rows belong to an organization: choose one first (POST /me/organization)" }
```

Eso es un `403` con el código `TENANT_REQUIRED`. Esto es «el filtro de tenant falla cerrado».

**Paso 4. Invita a una persona.** El token de la invitación se muestra **una sola vez**.

```bash
curl -X POST http://localhost:3000/organization_invitation/add ... -d '{ "email": "invitee@example.com" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 242,
    "organization_id": "52a8713a-14e3-41fe-817f-1570202c51af",
    "email": "invitee@example.com",
    "role_code": "CUSTOMER",
    "status": "pending",
    "expires_at": "2026-12-03T00:11:19.000Z",
    "invited_by": "e49b7dad-9e37-408f-a4e0-6e0cdb04c53f",
    "accepted_by": null, "accepted_date": null, "revoked_date": null,
    "created_date": "2026-11-30T00:11:19.000Z",
    "token": "<invitation-token>"
  },
  "info": "Invitation created: share the token now, it is shown only once"
}
```

La persona invitada (con sesión iniciada como `invitee@example.com`) llama a `POST /organization_invitation/accept` con `{ "token": "..." }` y recibe `{ "organization_id": "...", "role_code": "CUSTOMER" }`. Luego entra a la organización con `POST /me/organization`. El mismo token otra vez responde `409 "The invitation was already used"`; una persona con otro correo recibe `403 "The invitation is for another email"`.

**Paso 5. El último dueño no puede irse.** Si el único dueño intenta quitar su propia membresía (`DELETE /organization_member/delete?id=...`):

```json
{ "status": { "id": 17, "message": "Conflict", "http_code": 409 }, "data": null,
  "info": "This is the last active owner of the organization: give the owner role to another member first (there must always be one)" }
```

Y un rol que la plataforma no marcó para organizaciones se rechaza: `403 "An organization cannot give this role: only the roles marked is_org_assignable by the super admin (GET /roles)"`.

## 3. Cómo funciona por dentro

```mermaid
flowchart LR
    T[JWT con org + org_role] --> M[StartMiddleware<br/>runWithTenant org]
    M --> R[ruta -> controller -> service]
    R --> G[GenericRepository]
    G -->|entidad de tenant| F["agrega WHERE tenant_id = org"]
    G -->|sin org en el contexto| X[TenantRequiredError -> 403]
    G -->|entidad compartida| P[sin filtro]
```

**Modo.** `TENANCY.MODE` es una **clave que pide reinicio**: el proceso fija el modo cuando arranca (`fixTenancyModeAtStart`), así que una recarga en caliente no puede cambiarlo a medias. Un valor desconocido (un error de tipeo como `"mutli"`) se rechaza al arrancar en lugar de correr en silencio como `single`. `multi` también necesita `MODULES.organizations = true`.

**Un solo esquema para los dos modos.** El módulo `organizations` viene activo por defecto y crea sus tres tablas (`organizations`, `organization_members`, `organization_invitations`) en toda instalación; la columna `tenant_id` de las tablas de tenant siempre existe (admite nulos). En modo `single` las rutas del módulo responden `404`. Pasar de `single` a `multi` es, por lo tanto, solo un cambio de **datos**.

**Declarar una tabla de tenant.** En tu módulo:

```ts
export const ordersModule = defineModule({
    name: "orders",
    entities: [Order],
    tenantEntities: [Order],          // usa la columna "tenant_id"
    // o: tenantEntities: [{ entity: Order, column: "organization_id" }],
    // y di de quién es cada fila, para `tenancy:to-multi --strategy=per-user` (sección 3.4):
    // tenantEntities: [{ entity: Order, ownedBy: { userColumn: "user_id" } }],
    // una clave que nombra la cuenta en modo single y la empresa en multi (como el espacio del chat para los
    // clientes) la reescribe el propio módulo, dentro del mismo cambio:
    // tenancyMoved: async ({ to, query }) => { /* UPDATE ... */ return filasMovidas; },
});
```

**Qué hace `GenericRepository`** con una entidad de tenant, en modo multi:
- `findById`, `findAll`, `findByOptions`, `count`, `update`, `logicalRemove`, `remove` y los métodos masivos agregan `column = organization` a la consulta (a cada rama de un `where` de lista). Una fila de otra organización «no se encuentra»: **404, nunca 403**.
- `add()` escribe la organización de la petición; lo que diga el cuerpo se sobrescribe. `update()` nunca cambia la columna.
- `add()`, `update()` y los métodos masivos también revisan los **enlaces a otras tablas de tenant**. Una cita que nombra el servicio de otra organización se rechaza con `400`, `invalid_reference`: la misma respuesta que un id que no existe, así nadie averigua qué ids tienen los demás. No escribes nada para eso: bastan el `@ManyToOne` de la entidad y `tenantEntities`.
- Sin una organización en el contexto lanza `TenantRequiredError`, que se responde como `403 TENANT_REQUIRED` (nunca un 500).
- `createQueryBuilder()` se **rechaza** en una entidad de tenant (su `where()` reemplazaría el filtro). Para una consulta propia usa `getRepository()` y agrega tú mismo `this.tenantWhere()`.

**La organización del código en ejecución** vive en `AsyncLocalStorage` (`tenshi/tenancy/TenantContext.ts`), igual que la transacción ambiente. `StartMiddleware` la define desde el token para toda la petición.
- `runWithTenant(orgId, fn)`: un flujo que actúa sobre una organización dada (un **webhook** de un pago corre dentro de la organización de ese pago).
- `withoutTenant("reason", fn)`: llega a todas las organizaciones. Necesita una **razón escrita** y, dentro de una petición, escribe el evento de seguridad `tenant.bypassed` (quién y por qué). Solo para jobs del sistema y para el super admin de la plataforma.
- `requiredTenant()` lanza un error si no hay ninguna.

**Roles en una organización.** La fila de `organization_members` guarda `role_code`, un rol de la tabla global de roles ([guía de roles](roles-and-permissions.md)). Los roles son **plantillas globales**; una organización no define los suyos. En modo multi la semilla («seed») crea un rol de sistema más, **owner** (`TENANCY.OWNER_ROLE`, `org_owner`, nivel 70: por debajo del administrador, así que un dueño nunca puede dar el rol de administrador). Para una petición dentro de una organización, `res.locals.jwtData.role` tiene el rol **efectivo** (el de la membresía) y `platform_role` el de la plataforma. Así los permisos, `GET /me/permissions`, los niveles y la auditoría usan el rol de la organización sin cambios en tus rutas. El super admin de la plataforma **sigue siendo global**: para mirar dentro de una organización debe entrar en ella con `POST /me/organization` (auditado con `platform_admin: true`).

Dos reglas limitan qué roles puede dar una organización: solo los roles con `is_org_assignable` (cliente y dueño al principio, y solo los cambia el super admin), y nunca un rol con un permiso que quien lo da no tiene.

**Miembros e invitaciones.** Ambos son tablas de tenant. Un miembro tiene un estado `active`, `suspended` o `removed`. Quitar, suspender o cambiar el rol de un miembro **termina sus sesiones en esa organización** y mueve el sello de versión, así que surte efecto al instante en todos los procesos. Una invitación guarda solo el **SHA-256** de su token, vive `TENANCY.INVITATION_TTL_HOURS` (72, máximo 720), es para un correo y un solo uso (aceptarla corre con `FOR UPDATE`).

**Último dueño.** Quitar, suspender o bajar de rango a un dueño, o cerrar o borrar su cuenta, ejecuta `assertKeepsAnActiveOwner`: bloquea las filas de los dueños activos (`SELECT ... FOR UPDATE`) en la misma transacción. Dos retiros a la vez dejan un dueño (`409 last_owner`).

**Una organización cerrada no se borra**: `status = closed`, sus datos se quedan, sus sesiones terminan y nadie puede entrar.

**Cambiar = una sesión nueva.** `POST /me/organization` revisa la membresía activa de una organización activa, **cierra la sesión actual** (`end_reason: organization_switched`) y abre otra con `method: switch`. Un token es válido para **una** organización. Al iniciar sesión, la persona entra a la organización que usó por última vez (`last_used_at`). El refresco conserva la organización de su sesión.

**Pasar de `single` a `multi`** (`tenshi/tenancy/TenancyMigration.ts`):

```bash
npm run tenancy:status
npm run tenancy:to-multi -- --strategy=shared --owner=admin@example.com --name="My company"
# o una organización por cliente: npm run tenancy:to-multi -- --strategy=per-user (sección 3.4)
# luego pon TENANCY.MODE en "multi" en la configuración y reinicia
```

`to-multi` ejecuta las migraciones pendientes y la semilla, pregunta la estrategia (`shared` o `per-user`, sección 3.4), muestra lo que va a hacer, te pide escribir `migrate to multi` (o `--confirm="migrate to multi"` en un script), escribe un **respaldo** `.sql` en `backups/`, y en una transacción crea (o reutiliza) la organización por defecto, llena la columna de tenant vacía de cada tabla de tenant y convierte cada cuenta en miembro con su rol actual (el dueño recibe `org_owner`). No se borra nada, y puedes ejecutarlo otra vez para completar lo que falte.

**El cobro sigue al dueño.** En `multi` el dueño de una suscripción es la organización (`current_owner`, `owner_id`), así que en la misma transacción `to-multi` pasa lo que posee un **usuario** a la organización de la que ese usuario es **dueño**: la suscripción vigente con sus cambios y periodos, los contadores de uso, la prueba gratis, los cupones canjeados y la billetera de créditos con su libro (`owner_type` pasa a `organization` y `tenant_id` a la organización). `npm run tenancy:to-single` hace lo contrario (los registros de una organización pasan a su dueño; `tenant_id` queda vacío), tras la misma confirmación y un respaldo que también cubre las tablas de cobro. Es un `UPDATE`: no se borra nada y una segunda corrida no mueve más. El comando **no adivina**: un usuario que no es dueño de ninguna organización o de varias, una organización sin dueño activo o con varios, y dos lados que ya tienen el mismo tipo de registro (dos suscripciones vigentes, billeteras o pruebas, o un contador del mismo periodo; nunca se mezclan) conservan sus registros y salen impresos en «Left as they are» con el motivo, para que tú decidas. Ver [Formas de producto](../PRODUCT-SHAPES.md), sección 9.

**Rutas** (todas responden `404` en `single`): `GET /organization/get_all` (`organization.get_all`), `POST /organization/add` (`organization.create`), `PUT /organization/edit` y `DELETE /organization/delete?id=` (`organization.update`, `organization.close`), `GET /me/organizations`, `POST /me/organization`; miembros `GET /organization_member/get|get_all`, `POST .../add` (solo con `TENANCY.MEMBERS_DIRECT_ADD` encendido, si no `404`: la gente entra por invitación), `PUT .../edit?id=`, `DELETE .../delete?id=`; invitaciones `GET /organization_invitation/get|get_all`, `POST .../add`, `DELETE .../delete?id=` (revocar), `POST .../accept`.

| Clave | Valor por defecto | Qué hace |
|-----|---------|--------------|
| `TENANCY.MODE` | `single` | `single` o `multi`. **Reinicio.** |
| `TENANCY.OWNER_ROLE` | `org_owner` | Código del rol de dueño. |
| `TENANCY.MEMBER_ROLE` | vacío (= `ROLES.CLIENT_ROLE`) | Rol por defecto de un miembro nuevo. |
| `TENANCY.INVITATION_TTL_HOURS` | `72` | Duración de una invitación (máximo 720). |

Mira [la referencia de configuración](../CONFIGURATION.md).

**El admin de una organización (2.1).** En modo `multi` el rol `admin` es el administrador de **una organización**: nivel 60 (debajo del dueño, 70, para que un dueño pueda darlo), `is_org_assignable`, y solo permisos del alcance `organization` (ver [roles y permisos](roles-and-permissions.md)). Maneja miembros, invitaciones, roles por debajo de él y la facturación y los ajustes de su organización; nunca ve otra organización, las rutas de la plataforma le responden `403`, y no puede cerrar la organización, transferirla, ni degradar, quitar o suspender al dueño. El **dueño** tiene todo eso más cerrar la organización, transferirla (`POST /organization_member/:id/transfer_ownership`: el miembro pasa a dueño y el dueño anterior recibe `previous_owner_role`, en una transacción) y manejar a sus admins; siempre queda un dueño. `previous_owner_role` es opcional: cualquier rol que la organización pueda dar por debajo del dueño; sin él, el dueño anterior pasa a admin si la organización puede dar ese rol, y a miembro si no (no toda organización tiene admins). No se siembra ningún rol `org_admin`, y el super admin es el único rol con permisos `platform`. En modo `single` no cambia nada (el admin tiene nivel 80 y sus permisos).

El rol admin sigue al modo: `npm run tenancy:to-multi` y `tenancy:to-single` (que ahora pide `migrate to single`) lo cambian tras un respaldo y una confirmación escrita. Los dos piden su confirmación escrita, escriben antes un respaldo de los roles y se pueden repetir: la segunda corrida no cambia nada.

Lo que un módulo da a los **miembros** de una empresa (`grantMembers`, lo que escribe `--member-access`) también sigue al modo: `to-multi` lo da, y `to-single` lo quita, porque sin empresas nada separa sus filas. Si lo repites, `to-multi` no devuelve lo que le quitaste al rol Miembro.

**Una base que ya es multi-tenant con el rol admin viejo: `tenancy:repair-roles`.** `tenancy:to-multi` se detiene en una base que ya es `multi`, así que antes de 2.1 no había forma de quitar los permisos de plataforma (`subscription.*`, por ejemplo) a un rol admin que los conservaba. `npm run tenancy:repair-roles` (después del build: `npm run tenancy:repair-roles:prod`) hace solo eso: cuando el rol admin no es como dice `multi` (nivel 60, sin permisos que alcancen la plataforma), escribe una copia de `roles` y `role_permissions` (`--backup-dir=` para elegir dónde), te pide escribir `repair roles` (o `--confirm`), lo corrige en una transacción, lo deja en la auditoría e imprime lo que quitó y agregó. Si no hay nada mal, lo dice y no pregunta ni escribe nada. Se niega a correr cuando `TENANCY.MODE` no es `multi` (una base que sigue en single usa `tenancy:to-multi`). El aviso del arranque nombra este comando. Copia, confirmación escrita y una segunda corrida que no cambia nada es la forma habitual de reparar datos de producción (**estándar de la industria**).


### 3.1 Invitaciones, cerrar una empresa y sus números

- **Una invitación a la vez por correo.** Invitar a alguien que ya tiene una invitación de la empresa que todavía se puede aceptar responde `409 already_invited`: reenvía esa, o cancélala. Sin esta regla un doble clic ocuparía dos asientos y dejaría dos enlaces que sirven. Una invitación vencida o cancelada no cuenta.
- **Reenviar una invitación** (`POST /organization_invitation/:id/resend`, permiso `organization.invite`, cuerpo `{ send_email? }`). Una invitación pendiente o vencida recibe un token nuevo (el enlace viejo deja de servir), un vencimiento nuevo, `resend_count` + 1 y `last_sent_at`. La fila se bloquea (`FOR UPDATE`), el rol se revisa otra vez con las reglas de quien reenvía y `TENANCY.INVITATION_MAX_RESENDS` (5 por defecto) frena el abuso. Solo se guarda el SHA-256 del token, así que el enlace se muestra **una vez**, en la respuesta de crear o reenviar (`token`, `accept_url`, `email_sent`); el correo (`organizationInvitationEmail`) sale en el idioma de la cuenta invitada, luego `Accept-Language`, luego el del servidor. `POST /organization_invitation/add` acepta `send_email` (por defecto `true`). El estado en la lista es `pending`, `accepted`, `expired` (calculado con `expires_at`) o `canceled`, con `can_resend`, `resend_count` y `last_sent_at`. El evento `organization.invitation_resent` es un evento de seguridad.
- **Cerrar una organización** (`DELETE /organization/delete`, permiso `organization.close`, el dueño). Con un período pagado por delante (suscripción activa con precio recurrente o prepago, o un plan asignado) el cierre queda **programado para el último día pagado**: los cobros recurrentes se detienen ya (`cancel_at_period_end`), todos siguen trabajando y el dueño puede deshacerlo con `POST /organization/close_undo`. Sin período (plan gratis, prueba, `past_due`, precio 0, lifetime, período ya vencido) se cierra al momento. `GET /organization/close_preview?id=` muestra qué pasaría y no cambia nada. Cuando llega el día, el job `tenshi:organization-closings` (cada 10 minutos, por fecha de vencimiento, seguro de repetir) la cierra, termina la suscripción (sin reembolso), pierde los créditos que sobran (una fila `expire` en el ledger) y termina las sesiones. **Nunca se borra nada.** Los miembros reciben un aviso en la app y por correo (programado, deshecho, cerrado). Columnas: `organizations.closing_at`, `closing_requested_by`, `closing_subscription_id`.
- **`organization.billing`** tiene nombre y descripción en los [cinco idiomas](i18n.md) (como todo permiso de Tenshi), que muestra `GET /permissions`.
- **Números en la lista de la plataforma.** `GET /organization/get_all` agrega `members_count`, `plan_code`, `plan_name`, `covered_by_agency`, `subscription_status`, `closing_at` y, con el módulo credits encendido, `credit_balance`. Un espacio de cliente que paga su agencia muestra el plan y los asientos de la agencia, `covered_by_agency: true` y ninguna suscripción propia. Salen de tres consultas agrupadas por página, nunca una por fila (el gancho `enrichPage(rows, entities)` del adaptador; ver [Módulos y generador](../core/modules-and-generator.md)).
- **Respuestas con tipo.** Cada respuesta de las rutas de organizaciones, miembros e invitaciones, `/me/organizations`, `/me/context` y `/permissions` tiene su schema en `openapi.json` (ver [OpenAPI](openapi-and-generator.md)).
- **Códigos de error estables.** Cada rechazo de estas rutas trae `data.reason` (por ejemplo `invitation_used`, `resend_limit`, `closing_scheduled`, `closing_not_scheduled`): muestra tu propio texto según el código. El `message` siempre va en inglés, para desarrolladores ([ADR 0022](../adr/0022-english-api-with-stable-codes.md)).

### 3.2 Una cuenta con varias empresas, roles y asientos

- **Una cuenta con varias empresas.** Crear una empresa es una acción de la **cuenta**: `POST /organization/add` comprueba `organization.create` contra el rol de la **plataforma** (nunca el rol dentro de la empresa en la que estás), luego `TENANCY.USERS_CAN_CREATE_ORGANIZATIONS` (`403 creation_not_allowed`) y el tope `TENANCY.MAX_OWNED_ORGANIZATIONS` (por defecto 5, `0` = sin tope; `409 organization_limit`). El tope se cuenta dentro de una transacción con la fila del usuario bloqueada, así que seis peticiones a la vez dejan exactamente las permitidas. `POST /me/organization/leave { organization_id? }` sale de una empresa (el último owner recibe `409 last_owner`; la fila queda como `removed`). `GET /me/context` trae `organization: null` sin empresa y `can_create_organization`. **Una prueba gratis por cuenta dueña** (`PLANS.TRIAL_PER_OWNER_ACCOUNT`, por defecto `true`): un índice único en `billing_trials.owner_account_id` decide la carrera, así que crear más empresas nunca da más pruebas.
- **Formas de SaaS.** `GET /app/capabilities` trae `saas { shape, signup_creates_organization, users_can_create_organizations, max_owned_organizations, seats, org_custom_roles, members_direct_add, org_branding, custom_domains, sub_accounts }`, con `shape` = `personal` (modo `single`: una cuenta, sin empresas), `team` (modo `multi`: las personas crean y se unen a empresas) o `agency` (`multi` con `SUB_ACCOUNTS` encendido: una agencia y los espacios de sus clientes, sección 3.7). El instalador pregunta "What kind of SaaS is it?" (`--shape` `personal`, `team`, `team-solo` o `agency`; `--custom-roles`) y escribe los interruptores; `team-solo` es `team` vendido también a una sola persona (un plan con `members` = 1), así que las capacidades dicen `team`. `ORG_BRANDING` se lee desde 2.1 (sección 3.6) y `SUB_ACCOUNTS` desde 2.1 (sección 3.7). Apagar un interruptor nunca borra datos.
- **Roles por empresa** (`TENANCY.ORG_CUSTOM_ROLES`, apagado por defecto): mira [Roles y permisos](roles-and-permissions.md), sección 3.2. Rutas `/organization_role` y el permiso `organization.role_manage`.
  - **Los permisos que una empresa puede dar.** La pantalla que edita un rol necesita un interruptor por permiso, así que `GET /organization_role/permissions` (pide `organization.role_manage`) lista los permisos que un rol de empresa puede tener: solo los del alcance `organization` cuyo módulo está encendido, nunca uno de la plataforma, ordenados por `module` y luego por `key`. Cada elemento es el mismo de `GET /permissions` (`key`, `module`, `name`, `description`, `texts`, `scoped`, `scope`, `is_ui`; `name` y `description` llegan en el idioma de `Accept-Language`, uno de los [activos](i18n.md)) más `can_give`. Solo lee, así que también responde con `TENANCY.ORG_CUSTOM_ROLES` apagado (pero entonces `add`, `edit`, `reset` y `delete` responden `409 custom_roles_disabled`).
  - **Qué significa `can_give`.** Es la misma regla que aplican `add` y `edit` cuando rechazan con `permission_not_held` o `scope_not_held`, así que la pantalla y el servidor nunca discrepan: `"all"` = lo tienes para todas las filas, puedes darlo con cualquier alcance; `"own"` = lo tienes solo para tus propias filas, solo puedes darlo con alcance `own`; `null` = no lo tienes, no se puede dar (dibuja el interruptor deshabilitado y di por qué).
  - **¿Cuál elijo?** El interruptor de un permiso con `can_give: null` va deshabilitado: pide al dueño que te dé ese permiso primero. Si el rol ya lo tiene, el interruptor igual puede apagarlo (quitar un permiso siempre se puede: solo se revisa lo que se agrega), pero no volver a encenderlo. Con `"own"`, ofrece solo la opción «solo sus propias filas». Con `"all"`, ofrece todas (los permisos con `scoped: false` no tienen opción «own»).
- **Dos formas de meter a alguien en una empresa: invitar o agregar directo** (`TENANCY.MEMBERS_DIRECT_ADD`, **apagado por defecto**). La forma estándar, la que usan GitHub, Slack, Notion, Linear y Stripe, es la invitación: la empresa invita a un correo (`POST /organization_invitation/add`) y la persona acepta, así que ella está de acuerdo en entrar. `POST /organization_member/add { user_id | email, role_code? }` mete en la empresa una cuenta que **ya existe**, sin invitación. Con el interruptor **apagado** esa ruta responde `404` (la misma respuesta que una ruta que no existe, para todos, dueño y super admin incluidos, antes de leer el cuerpo y de buscar cualquier cuenta). **Encendido** funciona como antes: el mismo permiso (`organization.member_manage`), los mismos niveles, los asientos del plan, un miembro retirado vuelve, y el evento `organization.member_added` trae `via: "direct"`. El interruptor es en vivo (sin reiniciar) y `GET /app/capabilities` se lo dice al front en `saas.members_direct_add`.
  - **Por qué está apagado.** Cualquiera con `organization.member_manage` (el dueño y el admin por defecto) podría meter en su empresa **cualquier cuenta de toda la plataforma**: la persona no está de acuerdo, su nombre y correo quedan visibles para los demás miembros, y el `404 not_found` de un correo desconocido frente al `200` de uno conocido dice si un correo tiene cuenta (una enumeración). Eso solo es aceptable donde la empresa es dueña de las cuentas.
  - **¿Cuál elijo?** Un SaaS público donde la gente se registra sola (una herramienta de proyectos, una app de reservas): déjalo **apagado** e invita; soporte usa «entrar como soporte» y reenvía o copia el enlace de la invitación. Una herramienta interna donde la empresa crea y es dueña de las cuentas de su personal (una intranet, un back office con inicio de sesión único): **enciéndelo** (`"MEMBERS_DIRECT_ADD": true` en `TENANCY`, o `--direct-add=true` en `tenshi init`), porque nadie tiene que aceptar nada y la empresa ya sabe quién tiene cuenta.
- **Asientos** (`TENANCY.SEATS`, encendido por defecto, necesita el módulo billing): el límite de plan `members` cuenta los **miembros activos más las invitaciones pendientes**. Invitar, agregar un miembro, devolver uno suspendido, reenviar una invitación vencida y aceptar una responden `402` con `data { reason: "seats_limit", metric: "members", limit, used, members, invitations, plan, per_seat, upgrade_available }`. En un plan que se paga por asiento el límite es la cantidad de asientos que compró la empresa, y `per_seat: true` le dice a la pantalla que ofrezca más asientos en vez de otro plan ([facturación 3.12](billing.md#312-cobro-por-asiento)). La fila de la empresa se bloquea dentro de la transacción de cada una, así que dos invitaciones a la vez con un asiento libre dejan solo una. Una invitación aceptada conserva su propio asiento.
- **Lo que dice el enlace de una invitación antes de iniciar sesión.** `POST /public/invitation` con `{ "token": "..." }` (clave de API, sin JWT: el token es la prueba) responde `organization_name`, `agency_name` (la agencia que la administra, si es el espacio de un cliente), `role_name`, `email_hint` (`n***@example.com`: con qué cuenta entrar, sin revelar el correo), `status` (`pending`, `accepted`, `expired` o `canceled`) y `expires_at`. Tu front end lo usa para decir «Te invitaron a Café Norte» en vez de «Tienes una invitación», y para avisar a quien entró con otra cuenta antes de que pulse «Unirme». Un enlace reemplazado por uno más nuevo, o de una empresa cerrada, responde `404`.
- **Las invitaciones que esperan a una cuenta.** `GET /me/invitations` lista las invitaciones pendientes y sin vencer al email de la cuenta, en empresas activas donde la cuenta todavía no es miembro: `id`, `organization_id`, `organization_name`, `role_code`, `role_name`, `invited_by_name` y `expires_at` (nunca el token). `POST /me/invitations/:id/accept` entra sin el token, con las mismas revisiones y la misma respuesta que `POST /organization_invitation/accept` (`409 invitation_used`, `invitation_expired`, `invitation_revoked`, `402 seats_limit`). Las dos piden una cuenta con el email **comprobado** (`verified_at` lo ponen el enlace de confirmación, un inicio de sesión social o un cambio de email): con `AUTH.REQUIRE_EMAIL_CONFIRMATION` apagado cualquiera podría abrir una cuenta con el email de otra persona, así que una cuenta sin comprobar ve la lista vacía y recibe `404` (el token del email sigue sirviendo, porque tenerlo prueba el buzón). El enlace del email de invitación va a `/accept-invitation/{token}` (`EMAIL.LINKS.ACCEPT_INVITATION`).
- **Más en `GET /me/context`.** `organization.closes_at` es el momento en que ocurre un cierre programado (`null` si no hay ninguno), así todos los miembros ven el aviso sin preguntar `close_preview`. `create_organization_denied` dice por qué `can_create_organization` es `false`, con los códigos de `POST /organization/add`: `organization_limit` (la cuenta ya es dueña del máximo) o `creation_not_allowed` (el interruptor, el rol de plataforma o el modo `single`). `pending_invitations` cuenta lo que listaría `GET /me/invitations` (`0` con un email sin comprobar y en modo `single`), así una web puede llevar a ellas desde cualquier página, también a quien ya trabaja en una empresa.
- **Cada cambio de acceso se avisa.** Nadie se entera porque una pantalla dejó de abrir. Va en la app y por correo, en su idioma, y solo a esa persona:
  - La agregaron sin invitación (`MEMBERS_DIRECT_ADD`): `ORGANIZATION_ACCESS_ADDED`. Con una invitación no hay aviso: la aceptó ella misma.
  - La pusieron en pausa, o le devolvieron el acceso: `ORGANIZATION_ACCESS_PAUSED` y `ORGANIZATION_ACCESS_BACK`. Cuando fue el plan el que no tenía lugar, el aviso de la pausa es el del plan ([3.8](#38-ajuste-al-plan-espacios-en-pausa-el-tipo-de-empresa-y-la-consola)), y el del regreso es el mismo.
  - La sacaron: `ORGANIZATION_ACCESS_REMOVED`. Quien se va por su cuenta no recibe nada.
  - La empresa cambia de manos (`POST /organization_member/:id/transfer_ownership`): el dueño nuevo recibe `ORGANIZATION_OWNER_NOW` y el anterior `ORGANIZATION_OWNER_BEFORE`, con el nombre del otro. El segundo es el que más importa: si lo hizo alguien más con su sesión, así se entera. Los dos leen qué pasó con la tarjeta guardada ([pagos](payments.md#36-métodos-de-pago-guardados-principal-y-respaldo)): la de quien se va se quita, y el dueño nuevo recibe el último día que el plan está pagado.
  - Un espacio que entrega una agencia ([3.7](#37-agencias-espacios-de-cliente)): su dueño nuevo recibe `ORGANIZATION_OWNER_NOW`.
  - No se avisa: otro rol en la misma empresa, ni a quien crea una empresa. La lista completa: [qué avisos manda tu SaaS](notifications-and-email.md#qué-avisos-manda-tu-saas).

### 3.3 Las personas en las listas de miembros e invitaciones

- **Nombre y correo en cada fila de miembros.** `GET /organization_member/get_all` y `GET /organization_member/get` agregan `first_name`, `last_name` y `email` (los mismos nombres que la lista de usuarios de la plataforma), leídos de `users` con **un solo join** para toda la página, nunca una consulta por fila. Son `null` cuando la cuenta ya no existe (una cuenta borrada). Las respuestas de `add`, `edit`, `delete` y `transfer_ownership` también los llevan. Quien tiene `organization.member_read` ve el nombre y el correo de los demás miembros de esa organización (es lo que hacen GitHub y Slack); nadie ve personas de otra organización (`404` para un id de otra, lista vacía en una búsqueda).
- **Búsqueda, orden y páginas en el servidor.** `q` busca en `first_name`, `last_name` y `email` (cada uno por separado: `q=ana` encuentra el nombre o el correo, `q=ana rojas` no une los dos campos). `sort` acepta `id`, `user_id`, `role_code`, `status`, `last_used_at`, `created_date` y, nuevos, `name` (nombre y luego apellido, en la dirección de `order`) y `email`. `page`, `size` y `pagination.total` cuentan lo que deja la búsqueda. La web nunca tiene que bajar toda la empresa para buscar en ella.
- **Los miembros quitados son historial.** Sin `status`, la lista trae solo los miembros `active` y `suspended`, y el total y las páginas cuentan solo esos. `?status=removed` lista los quitados (la fila se queda cuando se quita a alguien, y vuelve si la persona se agrega de nuevo); `?status=active` y `?status=suspended` filtran como antes. `GET /organization_member/get?id=` sigue leyendo a un miembro quitado.
- **Quién invitó.** `GET /organization_invitation/get_all`, `get` y `delete` agregan `invited_by_name`: nombre y apellido de la cuenta de `invited_by` como un solo texto para mostrar, `null` si nadie invitó o la cuenta ya no existe. No hay búsqueda ni orden por él. (`GET /me/invitations` ya tenía `invited_by_name`, con el correo como respaldo.)
- **El filtro de estado de las invitaciones es el estado que ves.** Una invitación está `expired` cuando su fecha pasó, aunque nadie la haya tocado. Por eso `?status=pending` lista solo las que todavía se pueden aceptar, y `?status=expired` las que ya vencieron. Ejemplo: una invitación enviada el lunes que dura 7 días sale con `?status=pending` hasta el lunes siguiente, y con `?status=expired` después. El adaptador de una lista puede hacer lo mismo con sus propios valores calculados (`adjustListQuery`, junto a `enrichPage`).
- **Para tus propias listas.** `defineListSpec` acepta `joins` (una tabla que la lista puede leer, `{ person: { table: "users", from: "user_id", skipDeleted: true } }`), columnas escritas `alias.columna` en `search`, `filters` y `sort`, y `sortBy` (un nombre de orden para varias columnas: `{ name: ["person.first_name", "person.last_name"] }`). Funcionan en las listas que ejecutan su propia consulta con `applyListQuery` (un query builder de TypeORM) o `listSql`; el LEFT JOIN se agrega una sola vez y solo con identificadores del spec. Mira [OpenAPI y generador](openapi-and-generator.md) (la convención de las listas) y `MEMBER_LIST` en `tenshi/generics/CoreListSpecs.ts`, que ejecuta `OrganizationMemberRepository.listWithPeople`.

### 3.4 Pasar una app existente a multi-tenant

`npm run tenancy:to-multi` tiene dos estrategias y eliges una con `--strategy=` (si lo olvidas, una terminal pregunta; un script se detiene y nombra las dos). Para decidir, lee [Formas de producto: ¿Cuál elijo?](../PRODUCT-SHAPES.md#cuál-elijo).

| | `--strategy=shared` | `--strategy=per-user` |
|---|---|---|
| En una línea | Una organización para todos | Una organización por cliente |
| Para | Una app interna (un equipo) | Un SaaS donde cada cliente paga su propio plan |
| Organizaciones | Una (si ya hay una, se reutiliza). Su dueño es el super admin (`--owner`, `--name`) | Una por cada cuenta que no es el super admin y aún no está en una organización; la cuenta es su dueña; el nombre es nombre y apellido, si no hay, la parte del correo antes de la `@` (150 caracteres como máximo) |
| Filas sin organización | Todas van a la única organización, menos los destinos de webhooks del super admin: siguen siendo de la plataforma y reciben los eventos de todas las empresas | Cada una va a la organización de la cuenta a la que pertenece (mira `ownedBy` abajo) |
| Cobro | A la organización de la que su usuario es dueño | Igual: cada suscripción, billetera, prueba, cupones y contadores pasan a la organización de su cuenta |
| El super admin | Dueño de la organización | No recibe organización (opera la plataforma) |

**Di de quién es cada fila (`ownedBy`).** `per-user` necesita saber qué cuenta es dueña de cada fila. Una entidad de empresa lo dice en `defineModule`, de dos maneras:

```ts
tenantEntities: [
    // la fila tiene una columna con el id de la cuenta
    { entity: Note, ownedBy: { userColumn: "user_id" } },
    // la fila sigue a su padre: un trozo sigue a su documento, el documento sigue a su cuenta
    { entity: RagDocument, ownedBy: { userColumn: "user_id" } },
    { entity: RagChunk, ownedBy: { parent: RagDocument, column: "document_id" } },
    // columna del dueño de la cuota (el usuario en single, la organización en multi): sigue a la organización
    { entity: Upload, ownedBy: { userColumn: "user_id", billingColumn: "owner_id" } },
    // solo las filas con este valor siguen la regla (los vectores del RAG; otras fuentes se listan)
    { entity: EmbeddingVector, ownedBy: { parent: RagChunk, column: "source_id", onlyWhen: { column: "source", equals: "rag_chunk" } } },
],
```

Los módulos que trae Tenshi (`ai`, `rag`, `embeddings`, `uploads`) y los módulos que escribe `npm run tenshi generate` ya lo dicen. Las tablas de cobro y créditos no lo necesitan: el movimiento del cobro las maneja. Las tablas de organización no tienen filas sin organización.

**Nada se adivina.**

- Una tabla con filas sin organización cuyo módulo no dice de quién son **detiene el movimiento antes de cambiar nada**. El mensaje nombra la tabla y dice que declares `ownedBy` o uses `--strategy=shared`.
- Una fila cuya cuenta no existe, está borrada o es el super admin queda sin organización. El comando las lista (tabla, cuántas, algunas cuentas) para que decidas.
- Si ya existe una organización, sus miembros se quedan en ella; solo las cuentas que no son miembros reciben la suya. Correr `per-user` otra vez no crea nada más (también da organización a las cuentas creadas desde entonces).
- `--owner` y `--name` son solo para `shared`; con `per-user` renombra las organizaciones después.

Todo corre en una transacción con el respaldo de siempre (más las tablas que llena), sobre conjuntos de filas (organizaciones y miembros en lotes de 1 000, un `UPDATE ... JOIN` por tabla, el cobro en trozos de 500 dueños), así que aguanta decenas de miles de cuentas. Una sola fila de auditoría guarda los conteos. `npm run tenancy:status` muestra qué haría cada estrategia antes de elegir.

### 3.5 La consola de plataforma de las empresas

La consola es lo que la **plataforma** (el super admin) hace con las empresas de una app en modo `multi`: renombrar una, suspenderla y reactivarla, y entrar a ella como soporte. La pantalla es cosa del front end; aquí están las rutas y sus reglas.

- **Renombrar cualquier empresa.** `PUT /organization/edit?id=` `{ name }`. Sin `id` renombra la empresa activa, como antes. Con el id de otra empresa solo puede el super admin; cualquier otro recibe `404 not_found` (la regla de `close_preview`: la respuesta nunca dice que la empresa existe). El evento de auditoría dice `via: "platform"`. Una empresa cerrada no se puede renombrar (`409 organization_closed`).
- **Leer una empresa.** `GET /organization/get?id=` responde la fila de `get_all` (`members_count`, `plan_code`, `plan_name`, `subscription_status`, `credit_balance` si el módulo de créditos está activo, `closing_at`, `suspended_at`, `suspended_reason`). La plataforma (`organization.get_all`) lee cualquier empresa; los demás leen solo su empresa activa, y cualquier otro id (o uno que no existe) es `404 not_found`. `suspended_reason` se muestra solo a la plataforma y al dueño.
- **Llegar a la suscripción de cualquier empresa.** `GET /subscriptions`, `POST /subscriptions` y `PUT /subscriptions/{id}` (módulo `SUBSCRIPTION`) llegan a las suscripciones de **todas** las empresas cuando quien llama es el super admin, con o sin empresa activa (como lo hace `PUT /organization/edit?id=`), o un rol de plataforma que actúa fuera de toda empresa. Son rutas de la plataforma: `subscription.*` tiene `scope: "platform"`, el admin de una empresa no lo recibe, y quien actúa dentro de una empresa recibe `403` (antes un admin podía regalarse un plan sin pagar). La lista suma `organization_id`, `organization_name`, `owner` y `plan_name` a cada fila y acepta `?organization_id=` y `?q=` (el nombre de la empresa, el nombre y el correo de su dueño). `POST` recibe `{ organization_id, plan_code, current_period_end? }` y le da el plan a **esa** empresa (nunca a la activa: sin `organization_id` es `400`; una empresa desconocida `404`; una cerrada `409 organization_closed`). Los eventos y la auditoría dicen `via: "platform"` cuando la empresa no es la activa del super admin, y la auditoría de seguridad escribe `tenant.bypassed`. El detalle está en [facturación](billing.md#34-una-bajada-de-plan-que-espera-la-tarjeta-guardada-y-por-qué-cancela-el-dueño).
- **Suspender y reactivar.** `POST /organization/suspend?id=` `{ reason }` (de 3 a 500 caracteres, sin espacios a los lados) y `POST /organization/reactivate?id=`, ambas con el permiso `organization.suspend` (alcance de plataforma, no se da a ningún rol: solo lo tiene el super admin). El estado de una empresa es `active`, `suspended` o `closed`, y `get_all` acepta `?status=` con cualquiera. Motivos de `409`: `already_suspended`, `not_suspended`, `organization_closed`. No se borra nada.
  - **Sesiones y puertas.** Todas las sesiones de la empresa terminan. El refresh token de una de esas sesiones responde `401` con `reason: "organization_suspended"` en vez de `invalid_token`, para que la web diga por qué se cerró la sesión (una sesión que terminó porque la empresa **se cerró** responde `organization_closed`; cualquier otra sesión cerrada sigue en `invalid_token`). `POST /me/organization` hacia ella responde `403 organization_suspended`, y el inicio de sesión y el refresco nunca caen en ella. Un token de esa empresa que siga circulando recibe `403 organization_suspended` en la puerta, salvo en `/me/context`, `/me/organizations` (y su `/by-domain`), `/me/organization` y las visitas de soporte. `GET /me/organizations` sigue listando la empresa con `status: "suspended"`, y `suspended_reason` solo para su dueño, para que la persona sepa por qué no puede entrar.
  - **Invitaciones.** Aceptar una invitación a una empresa suspendida responde `409` con `reason: "organization_suspended"`; las invitaciones pendientes siguen pendientes y vuelven a funcionar al reactivar.
  - **El cobro se pausa** (módulo billing): sin renovación, sin reintento de un cobro fallido, sin correo de cobro y sin vencimiento mientras la empresa está suspendida. Al reactivarla, el fin del período pagado se corre por el tiempo que estuvo suspendida: pagada hasta el 2026-12-31, suspendida el 10-12 y reactivada el 15-12 queda pagada hasta el 2027-01-05. Una suscripción `past_due` sigue `past_due` y su cobranza continúa desde donde quedó. Los créditos se conservan. Sin el módulo billing no hay nada que pausar. Un cierre programado sigue programado: la empresa se cierra en su día, suspendida o no. Una suscripción que renueva el proveedor por su cuenta (Stripe, PayPal «automatic») se **pausa en el proveedor** cuando la empresa se suspende y se reanuda al reactivarla (Stripe mueve su próximo cobro al nuevo fin del periodo; PayPal se termina y el cliente paga a mano), y se **termina** cuando la empresa se cierra (ver [Pagos 3.4](payments.md#34-pausar-terminar-y-cambiar-en-el-proveedor-y-qué-recibe-el-front-end)). Un proveedor que falla nunca detiene la suspensión, la reactivación ni el cierre: se registra y el job reintenta.
  - **Se avisa al dueño.** Los dueños reciben un correo y un aviso, cada uno en su idioma, cuando la empresa se suspende, con el motivo, y cuando se reactiva. Ambos quedan en la auditoría con el motivo y quién lo hizo (`organization.suspended`, `organization.reactivated`).
- **Entrar como soporte.** `POST /organization/support_session?id=` `{ reason }` (de 3 a 500 caracteres) con el permiso `organization.support_access` (alcance de plataforma, solo el super admin). Responde tokens nuevos como `POST /me/organization`, marcados como **visita de soporte**: el token lleva el modo, la hora de fin y el id de la visita. La empresa puede estar `active` o `suspended` (una cerrada es `409 organization_closed`). Una visita **no crea membresía**: no ocupa un puesto y la persona no aparece en la lista de miembros. Dentro, soporte tiene los permisos del rol de dueño.
  - **Modo `read`.** Solo responden `GET` y `HEAD`; cualquier otra cosa es `403 support_read_only`, salvo terminar la visita y las rutas `/me/*` para salir.
  - **Modo `write`.** Todo lo que puede el dueño menos `organization.transfer` y `organization.close` (`403 support_not_allowed`). Cada cambio queda auditado con `via: "support"` y el id de la visita.
  - **Cómo termina una visita.** A su hora de fin (`TENANCY.SUPPORT_SESSION_MINUTES`; una petición posterior es `401 support_visit_ended`, y un refresco también), con `POST /organization/support_session/end` (tokens nuevos sin empresa), al cambiar a otra empresa, o cuando la empresa se suspende o se cierra. El super admin tiene **una sola visita abierta a la vez**: empezar otra termina la anterior.
  - **Qué muestra la app.** `GET /me/context` trae `support: { mode, until, reason, organization_id }` (`null` en una sesión normal): muestra un aviso. `GET /organization/support_visits` (quien tenga `organization.update` en la empresa activa) lista las visitas, la más nueva primero y paginadas: el **nombre** de quien entró (nunca el correo), el motivo, el modo y las horas. Sigue legible con `SUPPORT_ACCESS` en `off`, como historial.
- **Dos ajustes, solo en el despliegue.** `TENANCY.SUPPORT_ACCESS` (`off`, `read` o `write`, por defecto `read`) y `TENANCY.SUPPORT_SESSION_MINUTES` (por defecto 60, de 5 a 480) viven en `tenshi-config.json` o en el entorno, y **no hay ruta ni pantalla** que los cambie. Es a propósito: una cuenta de super admin robada no puede ampliar su propio acceso. Con `off`, `support_session` y su `end` responden `404`, y las visitas abiertas terminan al instante; si el ajuste baja de `write` a `read`, las visitas abiertas dejan de escribir. `GET /app/capabilities` los muestra como `saas.support_access` (`"off"` en modo single) y `saas.support_session_minutes`. `tenshi init` lo pregunta en modo `multi` (opción `--support-access=off|read|write`).
  - **¿Cuál elijo?** Un SaaS público donde los clientes son desconocidos para ti: deja `read` (el valor por defecto); soporte mira lo que ve el cliente, y lo que haya que cambiar lo hace el cliente o se hace con su acuerdo. Un equipo de soporte pequeño y de confianza de los clientes, con el cambio registrado en la auditoría: `write`. Un contrato con reglas estrictas de privacidad (salud, legal, finanzas) donde nadie de la plataforma puede entrar: `off`. La decisión está en el [ADR 0024](../adr/0024-platform-console-and-support-access.md).

### 3.6 Marca y marca blanca

Una empresa puede mostrar su propia cara dentro del SaaS. Es un interruptor del despliegue, `TENANCY.ORG_BRANDING` (`off`, `basic`, `white_label`) y, con el módulo de [facturación](billing.md) encendido, dos **características del plan**: `branding` y `white_label`. Existe solo en modo `multi` (en modo `single` las rutas responden `404` y las capacidades dicen `off`).

- **`off` (el valor por defecto).** No se muestra nada y las rutas responden `404` con `reason: "branding_off"`. Todas las empresas se ven igual.
- **`basic`.** La empresa tiene un **logo**, un **color de acento**, un **nombre para mostrar** y su nombre en los correos de sus invitaciones.
- **`white_label`.** Todo lo de `basic`, más: ocultar el «powered by» (`hide_powered_by`), un **slug** (una dirección estable para su página de ingreso, `/o/{slug}/sign-in`, que dibuja el front end), una lectura pública de la marca por ese slug y el **nombre del remitente** de los correos de la empresa (las invitaciones llegan de «Nombre de la empresa»; la dirección sigue siendo la tuya).

**Lo que se aplica a una empresa** es el interruptor y su plan juntos:

| Interruptor | El plan tiene | Nivel de la empresa |
|-------------|---------------|---------------------|
| `off` | lo que sea | `none` |
| `basic` | `branding` | `basic` |
| `basic` | ninguna | `none` |
| `white_label` | `white_label` | `white_label` |
| `white_label` | solo `branding` | `basic` |
| `white_label` | ninguna | `none` |

Sin el módulo de facturación decide solo el interruptor. **Bajar de plan nunca borra lo que la empresa guardó**: solo deja de aplicarse, y vuelve con el plan. Una empresa con un plan sin la característica que intenta guardar recibe `402 feature_not_in_plan` (`data: { feature, plan, upgrade_available }`) para que el front end muestre un botón de mejora. Las capacidades son públicas y se guardan en caché, así que no pueden decir qué incluye un plan: `GET /app/capabilities` trae solo el modo en `saas.org_branding`; el nivel y las características de **esta** empresa están en `GET /organization/branding` (`level`, `features`) y lo que se aplica está en el campo `branding` de `GET /me/context` (`null` cuando no se aplica nada).

**Rutas** (la empresa es siempre la del token; ninguna ruta recibe `?id=`, así que un rol de plataforma sin empresa recibe `403`):

| Ruta | Quién | Qué hace |
|------|-------|----------|
| `GET /organization/branding` | `organization.update` | Lo que guardó, lo que se aplica ahora (`level`, `applied`), el plan (`plan`, y `plan_name` para mostrar), las características, `on_accent` y los `limits` para el formulario. |
| `PUT /organization/branding` | `organization.update` | `{ display_name?, accent_color?, hide_powered_by?, slug? }`. `null` borra un campo. `hide_powered_by` y `slug` necesitan `white_label`: `404 white_label_off` si el interruptor está en `basic`, `402 feature_not_in_plan` si el plan no tiene la característica. |
| `POST /organization/branding/logo` | `organization.update` | `{ upload_id }`: una subida terminada de la persona (el módulo de [subidas](uploads.md) debe estar encendido, si no `404 uploads_off`). |
| `DELETE /organization/branding/logo` | `organization.update` | Quita el logo. |
| `GET /organization/branding/public?slug=` | pública (API key, sin token) | La marca de una empresa `white_label` por su slug: `display_name`, `logo_url`, `accent_color`, `hide_powered_by`. Nada privado. Una empresa cerrada, una que no existe, un slug que no se aplica y un slug mal escrito responden el **mismo** `404`. |
| `GET /organization/branding/logo_file/:file` | pública (sin llave, sin token) | El logo como imagen, para que una etiqueta `<img>` funcione. |

No se agregó ningún permiso nuevo: quien puede editar la empresa (`organization.update`, el dueño y el admin por defecto) edita su marca. Un rol que solo edite la marca es un rol que un proyecto puede agregar.

**El color de acento y el contraste.** El color es `#rrggbb` (un `#rgb` corto se expande y se pasa a minúsculas). Debe llegar a una razón de **3:1** contra el fondo claro `#ffffff` y contra el fondo oscuro `#17131f` (WCAG 2.x, el nivel AA para elementos que no son texto, lo que necesita un botón o un anillo de foco), y el texto encima (negro o blanco, el de mayor contraste, como `ON_ACCENT auto`) debe llegar a **4.5:1**. Si no, `400 low_contrast` con `data.details` por tema (`too_light` o `too_dark`) para que el formulario diga cuál falló. Un solo acento que debe servir en los dos temas es un tono medio; un color muy claro o muy oscuro se rechaza. La respuesta de `GET` trae `on_accent` (el color del texto que se debe usar y su razón).

**El slug.** De 3 a 40 caracteres, `a-z`, `0-9` y guiones simples en medio, que no sea una palabra reservada (`admin`, `api`, `app`, `www`, `login`...). Una empresa recibe uno al crearse (de su nombre; si ya está en uso, es muy corto o está reservado, se le agregan los primeros caracteres de su id, así que nunca choca), y las empresas que ya existen reciben uno en la migración, las más antiguas primero. Es **único** y **estable**: renombrar la empresa no lo cambia. Cuando una empresa cambia su slug, el viejo se guarda **90 días**: ninguna *otra* empresa puede tomarlo (un enlace viejo no debe abrir la página de otro), la misma empresa sí puede recuperarlo. `409 slug_taken` (en uso) y `409 slug_retired` (`data.available_at`) dicen por qué. Una empresa cerrada conserva su slug para siempre y su lectura pública es `404`.

**El logo.** La persona sube la imagen con el módulo de [subidas](uploads.md) (tus) y envía su `upload_id`; Tenshi comprueba que la subida esté terminada, sea de esa persona en la empresa activa y sea una imagen real **por sus bytes** (el tipo de contenido que venía nunca se cree): PNG, JPEG o WebP (sin SVG: puede llevar scripts), de máximo 512 KB y de 64 a 2048 píxeles por lado. Se **copia** a su propio lugar con un nombre al azar, así que la dirección pública (`/organization/branding/logo_file/<al-azar>.png`) no muestra el id de la empresa y el logo no desaparece si se borra la subida. Cuando se reemplaza o se quita un logo, su archivo viejo se borra del almacenamiento justo después de guardar el cambio (y también se borra un archivo nuevo cuyo guardado falló), así el almacenamiento no guarda huérfanos; si el almacenamiento lo rechaza, la petición igual sale bien y un log ERROR da la clave para borrarlo a mano. ¿Es estándar de la industria? Sí: borrar el archivo cuando ya nada lo usa es lo que hace la mayoría de las apps con avatares y logos.

**Los correos.** El correo de invitación nombra a la empresa con su nombre para mostrar (con `basic` o más). En un espacio que lleva la marca de su agencia nombra **la empresa a la que va a entrar la persona** y dice dónde está: «Sam te invitó a unirte a Café Norte en Agencia Horizonte». Con `white_label` además llega de «ese nombre» (el nombre del remitente se limpia como cualquier otro, mira [notificaciones y correo](notifications-and-email.md)). Los recibos, los correos de seguridad y los avisos de la plataforma conservan el nombre de la plataforma: son del SaaS, no de la empresa.

**¿Cuál elijo?** `off` es para un SaaS cuyas empresas son equipos que nunca se ven entre sí: nada que configurar. `basic` es para cualquier SaaS donde un cliente quiere ver su propio logo y color: es barato de construir, no cuesta confianza y la mayoría de las herramientas B2B lo ofrecen en el plan medio. `white_label` es para agencias y revendedores cuyos clientes no deben ver tu marca: es una función **premium** (quita tu publicidad y le da a cada empresa una dirección), así que amárrala a un plan. ¿Es estándar de la industria? Sí: logo y color en los planes de nivel medio, y «quitar la marca del proveedor» con su propia dirección en el nivel alto o como complemento, es como lo venden la mayoría de los SaaS B2B (mesas de ayuda, creadores de formularios, herramientas de citas). Las razones 3:1 y 4.5:1 son las de WCAG 2.x, las mismas que usa un sistema de diseño. La decisión y sus alternativas están en el [ADR 0029](../adr/0029-company-branding-slug-and-contrast.md).

| Modo | La empresa puede | Página pública por slug | Nombre del remitente | Características del plan | Cuándo |
|------|------------------|-------------------------|----------------------|--------------------------|--------|
| `off` | nada | no | el de la plataforma | ninguna | los clientes son equipos de un solo SaaS |
| `basic` | logo, color, nombre para mostrar | no | el de la plataforma | `branding` | los clientes quieren su propia apariencia |
| `white_label` | lo mismo, ocultar «powered by», un slug | sí | el de la empresa | `branding` + `white_label` | agencias y revendedores |

Pruebas: `test/unit/BrandingRules.test.ts` (contraste, slug, imagen), `test/integration/OrganizationBranding.test.ts` (migración, relleno, slug único) y `test/e2e/OrganizationBranding.e2e.test.ts` (las rutas en los tres modos).

Una empresa con marca blanca también puede abrir toda la aplicación en un dominio suyo: [3.9](#39-dominio-propio).

### 3.7 Agencias: espacios de cliente

Una **agencia** es una empresa que le da a cada cliente un **espacio de trabajo**: una empresa propia, colgada de la agencia. Es el interruptor `TENANCY.SUB_ACCOUNTS` (`false` por defecto; solo modo `multi`) con un segundo interruptor, `TENANCY.SUB_ACCOUNT_BILLING` (`parent` o `each`, ver «¿Cuál elijo?» más abajo). Con el interruptor apagado **no existe nada**: cada ruta de esta sección responde `404` con `reason: "sub_accounts_off"` (antes de revisar el permiso, para que nadie se entere de nada), el contexto dice `standard` y ninguna fila cambia.

**La estructura.** Un espacio de trabajo es una empresa normal (`organizations`) con `parent_id` apuntando a la agencia. **Un solo nivel**: un espacio no tiene hijos y una agencia nunca es hija. Dentro de un espacio las rutas de agencia responden `404 not_found`, como si no existieran. Cada espacio es su propio inquilino: sus filas, miembros, roles, invitaciones, contadores de suscripción y auditoría son suyos. La agencia es dueña de los espacios que crea (`created_by`), pero un espacio nuevo nace **sin miembros y sin dueño**: su gente viene de las reglas de abajo o del cliente.

**Acceso del equipo: reglas que se resuelven, nunca se copian.** La agencia escribe **reglas**: *el rol R de la agencia recibe el rol W dentro de los espacios*, con un **alcance**: `all` (todos los espacios de la agencia) o `assigned` (solo los espacios donde la persona está asignada; las asignaciones son por persona y espacio). Cuando una persona entra a un espacio, el backend calcula el rol con tres hechos: la persona es **miembro activo de la agencia** con rol R, existe una regla R→W y el alcance llega a este espacio. **No se escribe nada en `organization_members`.** Por eso no hay nada que limpiar: cuando se va una regla, una asignación o la membresía de la agencia, se va el acceso (sacar a una persona de la agencia también termina sus asignaciones, así que volver un día no le abre ningún cliente por sí solo), y las sesiones de esa persona dentro de los espacios **terminan al instante** (el token responde `401`). Si hay una membresía directa en el espacio, esa gana.

- **Anti-escalada.** Una regla la escribe quien puede dar ese rol: el rol R de la agencia debe estar por debajo del nivel del autor (el dueño puede mapear el rol dueño); W debe ser un rol de la lista de la plataforma que una empresa puede dar (`is_org_assignable`), **nunca dueño ni super admin**, estrictamente por debajo del nivel del autor y sin ningún permiso que el autor no tenga. Una regla con alcance `all` exige `organization.client_manage` con alcance `all`. Se rechaza con `403 forbidden_level` o los errores de rol de siempre. No se puede asignar a uno mismo ni a una persona de nivel superior.
- **Entrar a un espacio** es el cambio normal de empresa activa (`POST /me/organization`) y queda **auditado** (`organization.client_entered`, evento de seguridad). Sin acceso: `403 not_member`. Después `GET /me/context` dice `organization.kind: "client"` y `agency_access: { agency_id, agency_name, agency_role }`.
- **Sacar a una persona de la agencia** (o cambiarle el rol, o cuando se va) termina su acceso a todos los espacios al instante, en la misma operación.

**La gente del cliente.** Un espacio puede invitar a su propia gente como cualquier empresa. **Nunca ven la agencia**, a otros clientes ni a la gente de la agencia: ni en la lista de miembros, ni en las invitaciones, ni en el contexto, ni en `/me/organizations`, ni en ninguna ruta de agencia (`404`). `/audit` es un permiso de plataforma, así que un rol del cliente recibe `403`. Un rol dado del lado del cliente nunca toca a una persona de la agencia: la gente de la agencia no tiene fila directa en un espacio (agregarla responde `404 not_found`, aceptar una invitación responde `409 agency_member`; una fila que ya existía queda oculta y cambiarla o quitarla responde `404`).

**Endurecimiento (revisión de seguridad).** Una persona de la agencia entra **solo por las reglas**, aunque exista una fila directa suya en el espacio (por ejemplo una hecha antes de unirse a la agencia): esa fila se ignora y se oculta **mientras la agencia es dueña del espacio**, y el **traspaso la marca como quitada** (suave, auditada como `organization.member_removed`, `via: "agency_transfer"`). **Después del traspaso toda fila directa es decisión del cliente**: la regla «la gente de la agencia se oculta» termina ahí, así que una agencia que agrega al dueño del cliente a la agencia y lo suspende allá no puede ocultar la fila propia del dueño ni dejarlo fuera de su empresa. Después de un traspaso el rol de la agencia es el de la regla **solo si es el mismo rol del colaborador o no da nada más que él**: un nivel que no supera al del colaborador y ningún permiso que el rol del colaborador no tenga (con el mismo alcance o uno más amplio); si no, es el rol del colaborador (un nivel mayor con menos permisos igual dejaría a la persona manejar gente que el rol del colaborador no podría). Cada `POST /auth/refresh_token` resuelve el acceso a la empresa **otra vez**: sin acceso responde `401 invalid_token` y un rol cambiado es el actual, así cualquier falla de la revocación dura como mucho lo que vive un token de acceso. La renovación también **actualiza** `user_sessions.via_agency_id` cuando la forma de entrar cambió (una persona que entró directo y después se unió a la agencia), así una revocación posterior encuentra la sesión. El **inicio de sesión nunca entra a un espacio de cliente por la agencia**: salta las filas directas ocultas de una persona de la agencia y arranca en la primera empresa que cuenta (a un espacio se entra por la agencia solo cambiando de empresa). El cambio de empresa bloquea, **dentro** de la transacción que crea la sesión, todas las filas de las que depende el acceso, **siempre en el mismo orden** (la empresa, su agencia, la membresía de la persona en la empresa, su membresía en la agencia, las reglas, las asignaciones; el mismo orden que usan el traspaso y las revocaciones) y **antes** de la fila de la sesión que reemplaza; toda lectura es con bloqueo, así que ninguna crea la foto de la transacción y se ve una baja que se confirmó mientras el cambio esperaba (una revocación no puede colarse en medio y dos transacciones nunca se esperan en círculo). El cambio también queda en serie con suspender o cerrar la empresa, y un conflicto del motor (deadlock, tiempo de espera de un bloqueo o el error 1020 de MariaDB «record has changed since last read») se reintenta. Una sesión que entró por una agencia queda marcada (`user_sessions.via_agency_id`, migración `SessionViaAgency`, en la carpeta del módulo de auth, con el índice de la migración `SessionViaAgencyIndex`): quitar el acceso termina exactamente esas sesiones, con el interruptor encendido o apagado, y nunca la sesión de una persona que dejó la agencia y es miembro del cliente por derecho propio. La gente del cliente no ve quién de la agencia invitó o agregó a alguien: `invited_by`, `invited_by_name` y `added_by` salen `null` cuando el autor es de la agencia, y un espacio creado por una agencia tiene `created_by: null` (el dueño de un espacio es `parent_id`).

**No se oculta a propósito.** Dentro de un espacio de cliente las rutas de agencia responden `404` donde una agencia responde `200`: alguien puede saber que la empresa es un espacio de cliente. Lo que protege el aislamiento es **quién es la agencia** y quiénes son sus personas, no el hecho de ser un espacio.

**Propiedad y traspaso.** La agencia es dueña de lo que crea. Para entregar un espacio, el dueño de la agencia llama `POST /organization/clients/{id}/transfer` con `{ email, confirm }` (o `{ user_id, confirm }`, las mismas dos formas que `POST /organization_member/add`): `confirm` es el **nombre exacto** del espacio, escrito por la persona (uno distinto es `400`). El nuevo dueño debe **ser ya miembro activo y directo del espacio** (invitarlo primero, desde dentro del espacio: nadie pasa a ser dueño sin haber aceptado nada, y la agencia no necesita conocer ningún id; es lo que hacen GitHub y Atlassian). Si la cuenta no es miembro, no está activa o el email **no tiene cuenta**, la respuesta es **la misma** `400` en el campo enviado (`email` o `user_id`, `reason: "not_a_member"`): nunca dice qué cuentas existen. Una persona de la agencia es `400` con `reason: "agency_member"`. La membresía de esa persona **pasa a ser la de dueño** (no se crea ninguna fila, y terminan sus sesiones en el espacio para que entre con el rol nuevo; `organization.client_transferred` queda auditado, y recibe el aviso `ORGANIZATION_OWNER_NOW`). El nuevo dueño cuenta como una empresa más contra `TENANCY.MAX_OWNED_ORGANIZATIONS`: si ya posee el máximo, `409 organization_limit` y nada cambia (el super admin de la plataforma no tiene tope; el mismo tope aplica a `POST /organization_member/{id}/transfer_ownership`, así «una cuenta posee a lo sumo N empresas» vale por cualquier camino por el que una empresa recibe dueño). No se borra nada del cliente; las tarjetas que la gente de la agencia guardó en el espacio se quitan y no se vuelven a cobrar ([pagos](payments.md#36-métodos-de-pago-guardados-principal-y-respaldo)). La agencia **no tiene acceso desde ese momento** y el cliente decide, con `organization.transfer` (su dueño):

| Ruta (dentro del espacio) | Qué hace |
|---------------------------|----------|
| `GET /organization/agency_access` | El nombre de la agencia y el estado: `pending` (nada decidido) o `collaborator` con `collaborator_role`. `404` si el espacio no tiene agencia. |
| `PUT /organization/agency_access` `{ role_code }` | **La agencia se queda** como colaboradora. Su gente recibe el **menor** entre el rol de la regla y `role_code` (nunca dueño). |
| `DELETE /organization/agency_access` | **La agencia se va**: `parent_id` queda en `null`, el espacio es independiente para siempre y terminan las asignaciones de la agencia. |

Después del traspaso el espacio ya no lo cubre la suscripción de la agencia, no cuenta contra `client_workspaces`, no hereda la marca de la agencia y tiene las reglas de prueba de cualquier empresa. La agencia lo sigue listando (`transferred: true`).

**Cobro.** Ver [billing 3.9](billing.md#39-agencias-quién-paga-por-cada-cliente). En corto: con `parent` una suscripción (la de la agencia) cubre N espacios, cada uno con **sus propios límites**; con `each` cada espacio paga lo suyo.

**Marca.** Con `ORG_BRANDING: "white_label"` y las funciones de plan de la agencia, su marca (nombre visible, acento, «powered by», logo) cubre a sus espacios. Se **resuelve al leer**: un espacio nunca copia la llave del logo de la agencia. El logo propio del espacio gana si lo tiene. La ruta pública `logo_file` sigue sirviendo el logo de la agencia. Un espacio traspasado no hereda.

**El resumen.** `GET /organization/clients/overview?page=&size=` es de solo lectura y paginado: un ítem por espacio (estado, miembros usados y límite, plan, si la agencia lo cubre, estado de la suscripción) y totales (clientes, miembros, por estado, por plan). En `totals.by_status` cada espacio cuenta una vez, como `active`, `paused`, `suspended` o `closed`: uno en pausa no es uno activo. Solo cuenta los hijos de la propia agencia.

**Rutas.** El permiso es siempre el de la empresa del token.

| Ruta | Permiso | Qué hace |
|------|---------|----------|
| `GET /organization/clients` | `organization.client_read` | Los espacios de la agencia. |
| `POST /organization/clients` | `organization.client_manage` | `{ name }`: crea un espacio (`402 client_workspaces_limit` si el plan está lleno, ver billing). |
| `GET /organization/clients/overview` | `organization.client_read` | El resumen paginado. |
| `GET`, `PUT`, `DELETE /organization/agency_rules` | lectura / `client_manage` | Las reglas. `PUT { agency_role, client_role, scope? }` (`assigned` por defecto); `DELETE ?agency_role=`. |
| `GET`, `POST`, `DELETE /organization/clients/{id}/assignments` | lectura / `client_manage` | Quién está asignado a un espacio. `POST { user_id }`; `DELETE ?user_id=`. |
| `GET /organization/clients/{id}/possible_owners` | `organization.client_transfer` | Las personas a las que se puede entregar el espacio: sus miembros activos que no son de la agencia (lo que la pantalla ofrece en una lista). |
| `POST /organization/clients/{id}/transfer` | `organization.client_transfer` | `{ email \| user_id, confirm }`: entrega el espacio a uno de sus miembros (arriba). |
| `POST /organization/clients/{id}/pause`, `/resume` | `organization.client_manage` | Pausar o reanudar un espacio (sección 3.8). |
| `GET /me/client_workspaces` | ninguno (lo propio de cada persona) | Los espacios a los que la persona puede entrar, con el rol que recibiría (y `paused`). |
| `GET`, `PUT`, `DELETE /organization/agency_access` | `organization.transfer` | El cliente decide sobre la agencia (arriba). |

El admin y el dueño reciben `client_read` y `client_manage`; solo el dueño recibe `client_transfer`. Los errores: `404 sub_accounts_off`, `404 not_found`, `402 client_workspaces_limit` (`data: { limit, used, plan, upgrade_available, metric }`), `409 agency_member` (aceptar una invitación), `409 client_already_transferred`, `409 client_not_transferred`, `409 covered_by_agency`, `403 forbidden_level`, `403 not_member`. El traspaso agrega `400 not_a_member` (el nuevo dueño no es miembro activo, o el email no tiene cuenta: una sola respuesta para ambos), `400 agency_member` (el nuevo dueño es de la agencia) y `409 organization_limit` (el nuevo dueño ya posee `MAX_OWNED_ORGANIZATIONS`):

| Respuesta del traspaso | `data.errors` | Cuándo |
|------------------------|---------------|--------|
| `400` | `[{ field: "email" \| "user_id", code: "invalid", params: { reason: "not_a_member" } }]` | No es miembro, no está activa o no existe esa cuenta. Invitarla primero. |
| `400` | `[{ field, code: "invalid", params: { reason: "agency_member" } }]` | Una persona de la agencia no puede ser dueña del espacio del cliente. |
| `409` | `{ reason: "organization_limit" }` | El nuevo dueño ya posee el máximo de empresas. |

**Un ejemplo de principio a fin.** Una agencia de diseño (su dueño, un admin y un miembro) tiene una panadería como cliente:

```text
Dueño   POST /organization/clients { "name": "Example Bakery" }        -> espacio W1, sin miembros
Dueño   PUT  /organization/agency_rules { "agency_role": "owner",  "client_role": "admin",  "scope": "all" }
Admin   PUT  /organization/agency_rules { "agency_role": "member", "client_role": "member", "scope": "assigned" }
Miembro POST /me/organization { "organization_id": "W1" }              -> 403 not_member (no está asignado)
Admin   POST /organization/clients/W1/assignments { "user_id": "<miembro>" } -> el miembro puede entrar como member
Miembro POST /me/organization { "organization_id": "W1" }              -> 200, organization_role "member"
Dueño   DELETE /organization_member/delete?id=<miembro-en-la-agencia> -> el token del miembro en W1 responde 401 al instante
Dueño   POST /me/organization { "organization_id": "W1" }              -> el dueño entra al espacio (owner -> admin)
Dueño   POST /organization_invitation/add { "email": "panadero@example.com" }   -> el panadero queda invitado a W1
Panadero POST /organization_invitation/accept { "token": "..." }       -> el panadero es miembro de W1
Dueño   POST /organization/clients/W1/transfer { "email": "panadero@example.com", "confirm": "Example Bakery" }   -> el panadero es el dueño
Panadero PUT /organization/agency_access { "role_code": "member" }     -> la agencia se queda, como member
```

**¿Cuál elijo? `parent` o `each`**

| | `parent` (recomendado) | `each` |
|---|---|---|
| Quién paga | La agencia, una sola suscripción | Cada espacio, la suya |
| Los límites del plan | Por espacio (miembros, cuotas), tomados del plan de la agencia | Por espacio, de su propio plan |
| Cuántos espacios | El límite de plan `client_workspaces` de la agencia | El mismo límite del plan de la agencia: cuenta los espacios que la agencia tiene, pague quien pague |
| Los créditos de IA | La billetera de la agencia (`TENANCY.SUB_ACCOUNT_CREDITS: "shared"`), o una de cada cliente (`"own"`): ver [créditos](credits.md#los-clientes-de-una-agencia) | Cada espacio, los suyos |
| Sirve para | Agencias que revenden y pagan una sola factura | Marketplaces y plataformas donde el cliente es el comprador |
| Traspaso | El espacio sale del plan de la agencia | El cobro no cambia |

Es un modelo **estándar**: así funcionan las herramientas SaaS conocidas con espacios de cliente (una cuenta madre que paga muchos espacios hijos, o cada uno con su suscripción). El modo **queda fijo al crear el espacio** (`organizations.billing_mode`): cambiar el interruptor solo aplica a los espacios que se creen después. Si dudas, toma `parent`: es el valor por defecto, y la agencia siempre puede entregar un espacio a un cliente que luego lo paga.

Por qué se hizo así: [ADR 0030](../adr/0030-agency-access-is-resolved-not-copied.md). Pruebas: `test/e2e/OrganizationAgency.e2e.test.ts` (una prueba por caso de aislamiento), `test/integration/OrganizationAgency.test.ts` (migración) y `test/unit/AgencyAccess.test.ts` (la resolución del rol).

### 3.8 Ajuste al plan, espacios en pausa, el tipo de empresa y la consola

**Cuando el plan se achica.** Un cambio voluntario a un plan que no cabe responde `409 plan_over_limit`; una cancelación, un vencimiento o un cambio de la plataforma nunca falla, y lo que no cabe queda en pausa (invitaciones canceladas, los últimos miembros que entraron suspendidos, los espacios de cliente más nuevos en pausa). Las reglas, el orden y las rutas `GET /me/subscription/fit` y `quote.over` están en [billing 3.10](billing.md#310-cuando-lo-que-tienes-no-cabe-en-el-plan); la decisión es el [ADR 0031](../adr/0031-plan-fit-block-voluntary-downgrade-pause-on-cancel.md).

**Por qué un miembro está suspendido.** La fila de un miembro tiene `suspended_reason`: `"plan_limit"` cuando el plan de la empresa se achicó (vuelve solo cuando el plan crece), `null` cuando lo suspendió una persona o no está suspendido. Cambiar el estado a mano (`PUT /organization_member/edit`) lo borra: desde ahí el plan nunca devuelve a ese miembro por su cuenta.

**Un espacio de cliente en pausa.** `paused: true` con `paused_reason` `"plan_limit"` (se achicó el plan de la agencia) o `"manual"` (alguien de la agencia lo pausó). Mientras está en pausa:

- nadie entra: cambiar a él responde `409 workspace_paused` (igual para el equipo de la agencia y para la gente del cliente), el login nunca cae en él y toda sesión que estaba adentro termina (un refresh responde `401 workspace_paused`);
- no cuenta contra `client_workspaces`, y sus datos, miembros y reglas quedan como estaban;
- la agencia todavía lo puede entregar (eso lo reanuda: el cliente recibe una empresa activa) o cerrarlo desde la agencia con `DELETE /organization/delete?id=` (el único espacio sin dueño que la agencia puede cerrar desde fuera, para que uno en pausa no quede para siempre);
- `GET /organization/clients`, el resumen (`totals.paused`) y `GET /me/client_workspaces` muestran `paused`.

`POST /organization/clients/{id}/pause` y `/resume` (`organization.client_manage`, y una regla o la propiedad que alcance el espacio) son la forma en que una agencia elige cuáles quedan. Reanudar necesita espacio en el plan: si no, `402 client_workspaces_limit`. Una pausa manual nunca vuelve sola. La auditoría escribe `organization.client_paused` y `organization.client_resumed` con `via`.

**La regla por defecto de los dueños (`TENANCY.AGENCY_OWNER_ACCESS`).** Antes de la 2.1 una agencia nacía sin reglas, así que ni su dueña entraba a su primer espacio hasta que alguien escribiera una. Ahora, con `"all"` (el valor por defecto), el **primer** espacio de una agencia sin reglas agrega una: *el rol dueño entra a todos los espacios con el rol admin* (`ROLES.ADMIN_ROLE`), escrita por el sistema (`via: "system_default"` en la auditoría). Es una regla normal: la agencia la edita o la borra. Una agencia que tiene (o tuvo) reglas, y todos los espacios siguientes, nunca se tocan. `"none"` deja el comportamiento anterior. ¿Es el estándar? Sí: GoHighLevel deja que el dueño de la agencia llegue a todas las subcuentas por defecto. Mira [CONFIGURATION](../CONFIGURATION.md).

**El tipo de cada empresa.** `GET /me/organizations` suma `kind`, `agency` y `paused` a cada empresa, calculados en un solo lugar (`OrganizationKinds.ts`) que también usan `GET /me/context` (`organization.kind`) y la consola:

| `kind` | Cuándo | `agency` |
|---|---|---|
| `agency` | Una empresa dueña de un espacio de cliente (no entregado ni cerrado; uno en pausa cuenta) o cuyo plan permite espacios de cliente | `null` |
| `client` | Un espacio que su agencia todavía posee, **para una persona que entra a través de la agencia** | `{ id, name }` de la agencia |
| `standard` | Todo lo demás, incluido un espacio entregado y un espacio de la agencia **para la gente del propio cliente** (nunca se entera de que hay una agencia, ADR 0030) | `null` |

`agency_access` de `GET /me/context` es la otra mitad: el rol de la persona en la agencia cuando entró a través de ella (`null` si no). Con el interruptor apagado todo es `standard`. **Para la web:** si alguna empresa de la persona es `kind: "agency"`, llama a `GET /me/client_workspaces` y muestra los espacios de cliente a los que la persona puede entrar desde cualquier empresa; entrar a uno es `POST /me/organization`.

**La consola de plataforma de las empresas.** `GET /organization/get_all` (`organization.get_all`, solo la plataforma) ahora corre su propia consulta y suma a cada fila:

- `owner` (`{ id, name, email }` del **dueño activo más antiguo**, `null` cuando no hay, como un espacio que su agencia todavía posee) y `owners_count`;
- `kind`, `agency` y `paused`, como los ve la plataforma (lo que cada empresa es de verdad);
- el filtro `?kind=agency|client|standard` (un valor desconocido se ignora, con un encabezado `Warning`) y `?q=`, que ahora busca en el nombre **y en el correo de los dueños activos**. Sin `?sort=`, las más nuevas primero.

`GET /organization/get?id=` trae los mismos campos (una persona que lee su propia empresa ve el tipo que ve en `/me/organizations`). **Los miembros de cualquier empresa:** `GET /organization/console/{id}/members?q=&status=&page=&size=` (`organization.get_all`): nombre, correo, rol (`role_code` y el `role_name` que ve esa empresa), `status`, `suspended_reason` y `joined_at`, los más antiguos primero; sin `status`, los activos y suspendidos; `q` busca en el nombre, el apellido y el correo; `404` para un id que no existe. Nadie dentro de una empresa llega a estas rutas (`403`), ni siquiera el dueño de una agencia. `GET /subscriptions?organization_id=` (sección 3.5) da la suscripción de cualquier empresa.

Pruebas: `test/e2e/PlanFit.e2e.test.ts` (la pausa y sus puertas, el intercambio, el traspaso de un espacio en pausa, el tipo para la agencia y para el cliente, la regla por defecto con `"all"` y `"none"`, la consola y su aislamiento) y `test/unit/PlanFit.test.ts`.

### 3.9 Dominio propio

**En una frase:** una empresa abre toda tu aplicación en una dirección suya, `app.agency.com`, con su logo y sus colores, y su gente nunca ve la tuya.

**Un ejemplo.** Vendes un SaaS en `app.misaas.com`. Una agencia compra tu plan más alto, escribe `app.agency.com` en su página de marca, copia dos registros en el sitio donde compró su dominio y toca «Comprobar». Desde ese momento sus clientes entran en `https://app.agency.com`, ven el logo de la agencia sin ningún «powered by», y las invitaciones que manda también se abren ahí.

**Lo que hace el cliente**, una sola vez, en unos cinco minutos más lo que tarde el DNS (minutos, a veces horas):

1. Escribe su dominio. Debe ser un **subdominio** (`app.agency.com`, `portal.agency.com`), no el principal (`agency.com`).
2. Crea los **dos registros** que le muestra la aplicación, donde administra su dominio (Cloudflare, GoDaddy, Namecheap...):

   | Tipo | Nombre | Valor | Para qué sirve |
   |------|--------|-------|----------------|
   | `CNAME` | `app.agency.com` | `domains.misaas.com` | Trae las visitas a tu aplicación. |
   | `TXT` | `_tenshi-verify.app.agency.com` | un código largo | Demuestra que el dominio es suyo. |

3. Toca «Comprobar». Si falta un registro o tiene otro valor, la aplicación dice cuál es y qué encontró.

**Lo que se puede y lo que no:**

| Se puede | No se puede (y por qué) |
|----------|-------------------------|
| Toda la aplicación en su dominio, con su logo, su color y su nombre | **El dominio principal** (`agency.com`): las reglas del DNS no permiten un CNAME ahí. Puede redirigir `agency.com` a `app.agency.com` en su proveedor. |
| Sin «powered by» (`hide_powered_by`) | **Enviar correos desde su dominio**: hacen falta registros SPF y DKIM de cada cliente en tu proveedor de correo. El **nombre** del remitente es el suyo; la dirección sigue siendo la tuya. |
| Los enlaces de sus invitaciones en su dominio | **Un dominio para la API**: la API tiene una sola dirección. Solo la aplicación (el front end) cambia de nombre. |
| La misma gente, los mismos planes y permisos de siempre | **Una sola sesión para dos dominios**: el navegador guarda aparte la sesión de cada dirección. Quien entró en `app.misaas.com` vuelve a entrar en `app.agency.com`. |
| Un espacio de cliente de una agencia que no tiene dominio propio usa el de su agencia en sus invitaciones | **El ingreso con Google, Apple...** vuelve a tu dominio principal (`OAUTH.FRONTEND_REDIRECT_URL`): esos proveedores solo aceptan direcciones registradas de antemano. |
| Un pago hecho en su dominio vuelve a su dominio (`return_host`, más abajo) | **Las renovaciones y los avisos de cobro** conservan tu dominio principal: no hay nadie delante de una pantalla cuando se mandan. |

Los correos de la cuenta (confirmarla, recuperar la contraseña) conservan tu dominio principal: la cuenta es de la persona, y puede estar en varias empresas.

**Cómo lo enciendes:**

1. `TENANCY.ORG_BRANDING: "white_label"`, `TENANCY.CUSTOM_DOMAINS: true` y `TENANCY.CUSTOM_DOMAIN_TARGET: "domains.misaas.com"` (el nombre al que apuntan tus clientes: créalo en **tu** DNS, apuntando al servidor de tu front end). El servidor no arranca si falta alguno o está mal, y dice cuál.
2. Agrega la característica `custom_domain` a los planes que lo incluyen (junto a `white_label`). Sin ella: `402 feature_not_in_plan`. Sin el módulo de facturación decide solo el interruptor.
3. Prepara el HTTPS, el punto que sigue.

**HTTPS: ¿cuál elijo?** Cada dominio necesita su certificado (el candado). Tenshi no lo emite: lo hace lo que esté delante de tu aplicación, y **primero le pregunta a Tenshi**, para que nadie te haga pedir certificados de nombres que no son de un cliente. Hay tres formas habituales:

| | Caddy | Cloudflare for SaaS | Vercel |
|---|---|---|---|
| Qué es | Un servidor web gratuito que consigue solo los certificados (Let's Encrypt) la primera vez que alguien abre cada dominio | La red de Cloudflare delante de tu aplicación, con «custom hostnames» | El hosting de tu front end, que agrega dominios a tu proyecto |
| Costo | Gratis | Una cantidad de dominios gratis y luego un precio por cada uno (mira su página) | Incluido en los planes, con un límite (mira su página) |
| Lo que escribes | Un archivo de 20 líneas ([despliegue](../DEPLOYMENT.md#dominios-propios-de-tus-clientes)) | Una llamada a su API por cada dominio | Una llamada a su API por cada dominio |
| Elígelo cuando | Tienes un servidor propio (un VPS, Docker). **El más sencillo para empezar** | Ya usas Cloudflare, o necesitas protección contra ataques y velocidad en muchos países | Tu front end ya está en Vercel |

Con Caddy no hay nada más que hacer. Con Cloudflare o Vercel, tu código escucha tres eventos y llama a su API: `organization.domain_verified` (agrega el dominio), `organization.domain_failed`, y `organization.updated` con el cambio `branding.custom_domain` (el cliente lo cambió o se fue: quita el anterior).

**¿Es estándar de la industria?** Sí. Un subdominio con un CNAME más un registro TXT que demuestra de quién es, es como lo hacen Vercel, Shopify, Cloudflare for SaaS, HighLevel y la mayoría de los productos de marca blanca, y un certificado a pedido es como dan HTTPS los pequeños y medianos. La decisión y sus alternativas están en el [ADR 0032](../adr/0032-custom-domains-cname-txt-and-tls-outside.md).

#### Los estados, y qué pasa cuando algo se rompe

| `status` | Qué significa | ¿Abre la aplicación? |
|----------|---------------|----------------------|
| `pending` | Guardado, a la espera de su registro TXT | No |
| `verified` | Demostrado | Sí, mientras lo permitan el interruptor, el plan y la empresa (`applied`) |
| `failed` | Estaba demostrado y el registro faltó **3 días seguidos** | No |

- **La revisión diaria.** El job `tenshi:custom-domains` (04:40) busca el registro TXT de cada dominio que se demostró alguna vez. Tres días seguidos sin él apagan el dominio (`failed`): ahora podría ser de otra persona. Un DNS que no contesta nunca cuenta, así que una falla de la red no apaga a nadie. Cuando el registro vuelve, la siguiente revisión enciende el dominio sola.
- **Los avisos.** El dueño y los administradores reciben un aviso en la aplicación y un correo, en su idioma, cuando deja de funcionar (`CUSTOM_DOMAIN_FAILED`, con el registro que hay que volver a poner) y cuando funciona de nuevo (`CUSTOM_DOMAIN_RECOVERED`). No se avisa de un dominio que no se estaba usando (un plan más bajo).
- **Bajar de plan o apagar el interruptor no borra nada.** El dominio queda guardado y deja de aplicarse (`applied: false`); vuelve a funcionar cuando vuelve el plan o el interruptor. Quitarlo siempre se puede, con cualquier plan.
- **Dos empresas quieren el mismo dominio.** Gana quien controla el DNS. Si la otra empresa ya lo demostró: `409 domain_taken`. Si solo lo escribió, el `409` trae en `data.records` tu propio registro TXT: créalo, manda el dominio otra vez y es tuyo, ya comprobado. Así nadie puede apartar un dominio que no es suyo.
- **El código del registro TXT es de la empresa** y no cambia: quitar el dominio y volver a ponerlo no necesita un registro nuevo.

#### Las rutas

| Ruta | Quién | Qué hace |
|------|-------|----------|
| `PUT /organization/branding/domain` | `organization.update` | `{ domain }`. Lo guarda como `pending` y responde la marca con los dos registros. `400` con el motivo en `errors[0].params.reason` (`root_domain`, `own_domain`, `reserved_name`, `ip_address`). |
| `POST /organization/branding/domain/verify` | `organization.update` | Sin cuerpo. Pregunta al DNS ahora: `{ verified, custom_domain, check }`, donde `check.txt` y `check.cname` dicen `ok`, `missing`, `different` (con lo que encontró en `found`) o `unavailable`. Solo decide el TXT: el CNAME no se ve cuando el DNS del cliente usa un proxy. |
| `DELETE /organization/branding/domain` | `organization.update` | Lo quita. |
| `GET /organization/branding` | `organization.update` | Suma `custom_domain`: `enabled`, `included`, `domain`, `status`, `applied`, `url`, `target`, `records`, `verified_at`, `checked_at`, `failed_checks`. |
| `GET /public/branding/by-domain?host=` | pública (API key, sin token) | Lo que pregunta tu front end cuando llega una visita a un host que no es el suyo: lo mismo que por slug, más el `slug` y `organization_id`. El id es para el **servidor** de tu front end: no lo escribas en una página pública. La lectura por slug nunca lo dice. |
| `GET /me/organizations/by-domain?host=` | cualquier persona con sesión | Lo que pregunta tu front end después de iniciar sesión en un dominio propio: «¿cuáles de mis empresas abren aquí?». Las filas de `GET /me/organizations` (los mismos campos y valores) de la empresa del dominio **y** de los espacios de cliente que su marca cubre ahora. `[]` si la persona no tiene ninguna ahí: tu web se lo dice y la manda al dominio principal. El mismo `404 not_found` de la lectura pública si el host no abre ninguna empresa. `Cache-Control: private, no-store`. |
| `GET /public/tls/allowed?domain=` | pública (API key, sin token) | `200` si se puede emitir un certificado, `404` si no. |

Con el interruptor apagado las tres primeras responden `404 custom_domains_off`. Las dos públicas responden el **mismo** `404` para un dominio que nadie tiene, uno pendiente o fallado, o uno cuya empresa está cerrada, suspendida, en pausa o en un plan sin él: un extraño no aprende nada. Dicen `Cache-Control: public, max-age=30`, así que tu front end puede guardar la respuesta 30 segundos. `GET /app/capabilities` trae `saas.custom_domains`.

**Ejemplo: el cliente de una agencia inicia sesión en el dominio de la agencia.** Un miembro de una panadería, un espacio de cliente de una agencia, abre `app.agency.com`. Tu web pregunta `GET /me/organizations/by-domain?host=app.agency.com` y recibe una fila: Panadería, con `kind: "standard"` y `agency: null`, como siempre. Lo deja entrar, y nada en la respuesta dice que esa es su agencia. Si la agencia entrega la panadería, la misma pregunta responde `[]` desde ese momento. La gente de la agencia ve la agencia en esta lista; los espacios en los que entra están en `GET /me/client_workspaces`.

#### Un pago vuelve al dominio donde se hizo

La página donde paga el cliente (Stripe, PayPal, Tilopay) no es tuya: al terminar manda el navegador a una dirección que le dio Tenshi. Por defecto es `PAYMENTS.RETURN_URL`, en tu dominio principal, donde alguien que entró en `app.agency.com` no tiene sesión. Por eso tu web dice dónde está la persona:

```
POST /me/subscription
{ "plan_code": "pro", "provider": "stripe", "flow": "redirect", "return_host": "app.agency.com" }

Pagó    -> https://app.agency.com/billing/return?payment=PAY-7KQ2M9XWAB
Canceló -> https://app.agency.com/billing/plans?canceled=1&payment=PAY-7KQ2M9XWAB
```

- **Es opcional** y va en el cuerpo de toda ruta que puede abrir la página de un proveedor: `POST /me/subscription`, `/me/subscription/renew`, `/me/subscription/change`, `/me/subscription/seats` y `/me/credits/packs/{id}/purchase`. Manda siempre el host de la visita; en tu dominio principal no cambia nada.
- **Solo cambia el dominio.** La ruta y los parámetros son los de `PAYMENTS.RETURN_URL` y `PAYMENTS.CANCEL_URL`.
- **Nunca es una redirección abierta.** Solo vale si ese host abre **ahora** la empresa activa, con la regla de `GET /me/organizations/by-domain`: su propio dominio, o el de la agencia cuya marca la cubre. Cualquier otro host (de otra empresa, inventado, `pending` o con el interruptor apagado) se ignora y el cliente vuelve a tu dominio principal.
- **Nunca frena un pago.** Un `return_host` equivocado no es un error.

**¿Es estándar de la industria?** Sí: Shopify y Stripe piden la dirección de regreso en cada compra, y compararla con una lista de dominios conocidos es la protección habitual.

Un nombre se guarda en minúsculas, y uno con otras letras (`app.peluquería.com`) en su forma del DNS (Punycode). Nunca se aceptan: tu propio dominio y sus subdominios (los de `COMPANY.FRONT_END_HOST`, `COMPANY.BACKEND_HOST` y el destino), una IP, `localhost` ni las terminaciones reservadas (`.local`, `.internal`, `.test`...).

Pruebas: `test/unit/CustomDomain.test.ts` (los nombres, la comprobación del DNS con un resolver inventado, los interruptores, los avisos y los enlaces) y `test/e2e/OrganizationDomain.e2e.test.ts` (guardar, comprobar y quitar, el 402, las rutas públicas, dos empresas y un dominio, las invitaciones, la revisión diaria) y `test/e2e/ReturnHost.e2e.test.ts` (a dónde vuelve un pago). Ninguna prueba pregunta a un DNS real.

## 4. Por qué se hizo así

- **El mismo esquema en los dos modos.** La alternativa era un conjunto distinto de tablas para multi-tenant. Eso convierte la migración entre modos en un cambio de esquema arriesgado y duplica la matriz de pruebas. Con un solo esquema y un `tenant_id` que admite nulos, pasar a `multi` solo llena datos, y `schemaDiff` queda vacío en los dos modos. Costo: tres tablas pequeñas y una columna que no se usa en `single`. Mira el [ADR 0003](../adr/0003-same-schema-single-and-multi-tenant.md).
- **El filtro vive en el repositorio y falla cerrado.** Las alternativas eran un `WHERE` en cada consulta (una consulta olvidada es una filtración de datos), o una base de datos por tenant (aislamiento fuerte pero una operación pesada). Con una base de datos compartida y un filtro en `GenericRepository`, el camino seguro es el predeterminado, y «sin organización» es un error, no «todo». Costo: una consulta SQL propia debe acordarse de `tenantWhere()`; `createQueryBuilder()` se rechaza a propósito para recordártelo. Mira el [ADR 0018](../adr/0018-tenant-filter-fails-closed.md).
- **404 y no 403** para la fila de otro tenant. Un 403 dice «existe pero no puedes». Un 404 no revela nada.
- **Cambiar de organización crea una sesión nueva.** Cada sesión (y sus tokens) pertenece a una organización, así que «quitar a esta persona de esa organización» es «cerrar sus sesiones allí» con el mecanismo que ya existe, y sin una consulta extra en cada petición. Costo: dos pestañas del navegador en dos organizaciones de la misma persona no pueden convivir (el segundo cambio cierra el primero).
- **Los roles son plantillas globales**, y la membresía elige una. Roles por organización necesitarían otro índice único (`UNIQUE(organization_id, code)` no funciona en MariaDB cuando `organization_id` es `NULL`) y una caché de permisos más grande. Queda como una mejora futura; el rol efectivo ya es el único punto de cambio.
- **Sigue valiendo un rol por usuario** ([ADR 0002](../adr/0002-one-role-per-user.md)): la persona tiene un rol de plataforma, y un rol por membresía.

## 5. Qué protege

- **Lecturas y escrituras entre organizaciones**: las filas de otra organización son invisibles para leer, listar, contar, editar y borrar, también con un id adivinado o un `tenant_id` falsificado en el cuerpo.
- **Filtros olvidados**: sin organización = error; `createQueryBuilder()` rechazado.
- **Escalada de privilegios dentro de una organización**: nadie da un rol de su nivel o mayor, ni un rol con un permiso que le falta, ni un rol de plataforma (`is_org_assignable`).
- **Organizaciones huérfanas**: el último dueño no puede irse (con bloqueos de fila, así que dos a la vez no pueden tener éxito los dos).
- **Acceso obsoleto**: un miembro quitado o suspendido pierde su token para esa organización al instante, en todos los procesos.
- **Abuso de invitaciones**: el token se guarda como un hash y se muestra una sola vez, es de un solo uso, está atado a un correo, expira, y uno revocado nunca funciona. El token nunca va a un evento ni a la auditoría.
- **Jobs y webhooks sin petición** corren **sin** organización, así que tocar una tabla de tenant desde ellos falla hasta que usen `runWithTenant` o `withoutTenant("reason")`. Es intencional; obliga a tomar una decisión.
- **Errores comunes**: una llave de caché con datos de tenant sin la organización (inclúyela: `currentOrganizationId()`); SQL directo sobre una tabla de tenant sin `tenantWhere()`.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|------|----------|
| `test/e2e/Organizations.e2e.test.ts` | `a user of A never reads, lists, counts, edits or deletes the rows of B (not with another id, not with tenant_id in the body)`; `without a membership nobody enters an organization; without an organization the tenant rows are refused (403)`; `an organization never stays without an active owner, also with two removals at the same time`; `invitations: once, for the invited email, before they expire, and never after a revocation`; `closing an organization ends every session in it...`. |
| el mismo archivo | `creating an organization makes the user its owner; POST /me/organization gives tokens for it and ends the old session`; `an organization only gives the roles the super admin marked, and never one with a permission its owner lacks`. |
| `test/integration/Tenancy.test.ts` | `multi-tenant mode has the same schema: the migrations are the entities (schemaDiff empty)`; `GenericRepository keeps every query of a tenant entity in the organization of the context, and fails closed without one`; `single -> multi: refused with two organizations; with the confirmation and a backup it moves the data, and it can run again`. |
| `test/unit/Tenancy.test.ts` | `runWithTenant keeps it across awaits; requiredTenant fails closed; withoutTenant needs a reason and is audited`; `multi-tenant: every generic method keeps to the organization of the context; the body never chooses it`; `single mode: nothing changes`. |
| `test/e2e/BillingMulti.e2e.test.ts` | La suscripción, los contadores y los cupones pertenecen a la organización (mira la [guía de facturación](billing.md)). |
| `test/support/entities/TestTenantNote.ts` y `test/e2e/fixtures/TestTenantNoteRoutes.ts` | El ejemplo más pequeño de una tabla de tenant y su módulo. |
| `test/e2e/OneAccountManyCompanies.e2e.test.ts` | Un owner de una empresa crea otra (decide el rol de la plataforma, no el de dentro), el interruptor y el tope también con peticiones al mismo tiempo, salir de una empresa y una prueba por cuenta dueña. |
| `test/e2e/OrganizationSeats.e2e.test.ts` | El límite de plan `members` cuenta miembros activos más invitaciones pendientes: `402 seats_limit` al invitar, agregar, devolver y aceptar; dos invitaciones a la vez con un asiento libre dejan solo una. |
| `test/e2e/OrganizationAgency.e2e.test.ts` | La agencia: `an agency person that is not assigned cannot enter an assigned workspace...`; `removing a person from the agency removes their access to the workspaces at once`; `the people of a client see nothing of the agency on any route...`; `another agency cannot see or enter foreign workspaces...`; `anti-escalation by rule...`; los dos traspasos; `the new owner of a transfer is an active member of the workspace...` (la misma negativa para alguien que no es miembro y para un email desconocido, `agency_member`, el tope de empresas); `after the transfer the owner of the client may join the agency and be suspended there...`; `a login never enters a client workspace through a hidden row...`; `a session that began directly is marked as coming through the agency...`; `parent billing...`; y `with the switch off nothing exists...`. |

## 7. Para entrevistas

**P:** ¿Cuáles son las tres formas de aislar tenants y cuál usa Tenshi?
**R:** Una base de datos por tenant, un esquema por tenant, o un esquema compartido con una columna de tenant. Tenshi usa el esquema compartido con `tenant_id`: lo más barato de operar y migrar, con el aislamiento aplicado en el repositorio en lugar de en la base de datos.

**P:** ¿Qué significa aquí «falla cerrado»?
**R:** Si el código no puede saber para qué organización actúa, la consulta se rechaza (403 `TENANT_REQUIRED`) en lugar de correr sin filtro. Un filtro ausente filtraría los datos de todos los tenants; un rechazo solo rompe una petición.

**P:** ¿Por qué la fila de otro tenant responde 404 y no 403?
**R:** Un 403 confirma que la fila existe. Un 404 es lo que recibiría quien llama por una fila que no existe, así que no hay nada que sondear (también frena la enumeración de ids).

**P:** ¿Cómo sabe el tenant un job en segundo plano o un webhook, que no tienen petición?
**R:** No lo sabe. La organización vive en `AsyncLocalStorage`, definida desde el token de una petición. Un webhook busca el pago y corre con `runWithTenant(payment.organization_id)`; un job del sistema usa `withoutTenant("reason")`, que es explícito y queda auditado.

**P:** Una persona pertenece a dos organizaciones. ¿Cómo se deciden los permisos?
**R:** El token tiene una organización activa y el rol de la membresía allí (`org_role`). Las revisiones de permisos usan ese rol efectivo. Para actuar en la otra organización la persona cambia, lo que cierra la sesión vieja y emite tokens nuevos.

## 8. Pruébalo tú

Las reglas de tenancy sin base de datos:

```bash
npx jest test/unit/Tenancy.test.ts
```

Observa `runWithTenant keeps it across awaits; requiredTenant fails closed; withoutTenant needs a reason and is audited` en la lista de pruebas que pasan, y lee lo que verifica.

Luego, con la app corriendo (`npm run dev`) en modo `single`, ejecuta `npm run tenancy:status`: imprime el modo, el número de organizaciones y, por cada tabla de tenant, cuántas filas no tienen organización. Para ver el flujo completo con una base de datos, ejecuta la prueba e2e y lee su primera prueba junto a las respuestas de esta guía (necesita la base de datos de pruebas de [TESTING.md](../TESTING.md)):

```bash
npx jest test/e2e/Organizations.e2e.test.ts --runInBand
```

---
**Anterior:** [Transacciones y concurrencia](../core/transactions-and-concurrency.md) · **Siguiente:** [Facturación: planes, suscripciones, cupones](billing.md) · **Índice:** [Índice de la documentación](../README.md)
