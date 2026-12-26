# Roles y permisos

> **Módulos cubiertos:** `roles`
> **Nivel:** intermedio  ·  **Tiempo de lectura:** 17 min
> English: [original](../../en/modules/roles-and-permissions.md)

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

La autenticación dice **quién** eres ([guía de auth](auth.md)). La autorización dice **qué puedes hacer**. En Tenshi esto es **RBAC** (control de acceso basado en roles): cada usuario tiene **un solo rol**, y un rol es una lista de **permisos** como `document.get_all` o `payment.update`.

Los roles y permisos viven en la base de datos, así que un administrador puede crear un rol o cambiar lo que puede hacer **sin desplegar**. Dos ideas de seguridad recorren todo el módulo: cada rol tiene un **nivel** (un número), y nadie puede dar más poder del que tiene (**anti-escalada de privilegios**).

## 2. Un ejemplo pequeño y completo

**¿Qué puedo hacer?** Cualquier usuario con sesión iniciada puede preguntarlo. Esta es la respuesta para un cliente normal (acortada: la lista real tiene 25 permisos).

```bash
curl http://localhost:3000/me/permissions \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "role": { "code": "CUSTOMER", "name": "Customer", "level": 10, "system_key": "client" },
    "permissions": [
      { "key": "document.create", "scope": "all" },
      { "key": "document.get_all", "scope": "all" },
      { "key": "organization.create", "scope": "all" }
    ],
    "ui": ["ui.organizations", "ui.products"]
  },
  "info": "Your permissions"
}
```

| Campo | Significado |
|-------|---------|
| `role.level` | El poder del rol (client 10, admin 80, super admin 100...). Lo usan las reglas de anti-escalada. |
| `role.system_key` | `client`, `admin`, `super_admin` (y `owner` en [multi-tenant](multi-tenant.md)) para los roles que Tenshi necesita; `null` para un rol que tú creaste. |
| `permissions[].key` | `module.action`, en minúsculas. |
| `permissions[].scope` | `all` (todas las filas) u `own` (solo las filas del usuario). |
| `ui` | Llaves que empiezan con `ui.`: pantallas o menús que el front end puede mostrar. No son rutas. |

**Crea un rol y dale permisos** (como super admin; el rol necesita `role.manage`).

```bash
curl -X POST http://localhost:3000/roles \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "code": "support", "name": "Support", "level": 50, "description": "Reads documents" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "code": "support", "name": "Support", "description": "Reads documents", "level": 50,
    "system_key": null, "is_public": false, "is_default": false, "is_org_assignable": false,
    "permission_count": 0, "permissions": []
  },
  "info": "Role created"
}
```

```bash
curl -X PUT http://localhost:3000/roles/support/permissions \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "permissions": ["document.get_all", { "key": "document.update", "scope": "own" }] }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "code": "support", "name": "Support", "description": "Reads documents", "level": 50,
    "system_key": null, "is_public": false, "is_default": false, "is_org_assignable": false,
    "permission_count": 2,
    "permissions": [
      { "key": "document.get_all", "scope": "all" },
      { "key": "document.update", "scope": "own" }
    ]
  },
  "info": "The permissions of the role were updated"
}
```

Aquí `document.update` tiene el scope `own`: este rol puede editar **solo sus propios** documentos. Un permiso sin scope significa `all`.

**Dale el rol a un usuario.** Las sesiones del usuario se cierran para que los tokens viejos dejen de servir y el próximo login traiga el rol nuevo:

```bash
curl -X PUT http://localhost:3000/users/{{user_id}}/role \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "role_code": "support" }'
```

La respuesta es el usuario (`"role": "support"`, `"account_status": "active"`, ...) con `info: "The role of the user was changed (its sessions were closed)"`.

**La anti-escalada en acción.** Un rol «Manager» (nivel 50) que tiene `role.manage` y `document.get_all` intenta dos cosas:

```bash
# un rol por encima de su propio nivel
curl -X POST http://localhost:3000/roles ... -d '{ "code": "boss", "name": "Boss", "level": 60 }'
```

```json
{ "status": { "id": 9, "message": "Forbidden", "http_code": 403 }, "data": null,
  "info": "You can only manage roles of a level lower than yours" }
```

```bash
# un permiso que no tiene
curl -X PUT http://localhost:3000/roles/junior/permissions ... -d '{ "permissions": ["payment.update"] }'
```

```json
{ "status": { "id": 9, "message": "Forbidden", "http_code": 403 }, "data": null,
  "info": "You cannot give the permission \"payment.update\": you do not have it" }
```

**El rol de las cuentas nuevas es la excepción.** El rol por defecto (`is_default`, el que recibe un registro, como
`CUSTOMER`) lo da quien puede crear usuarios o dar roles **sin tener sus permisos**: cualquiera lo recibe al registrarse,
así que darlo no abre nada nuevo. Su nivel debe seguir debajo del de quien lo da (`403 forbidden_level`), y todos los
demás roles siguen la regla. `GET /roles` lo marca `can_assign: true` para esas personas.

## 3. Cómo funciona por dentro

**Las tablas** (migración `tenshi/migrations/1795478401300-RolesAndPermissions.ts`, idempotente):

| Tabla | Qué guarda |
|-------|---------------|
| `roles` | `code` (el mismo que `users.role_code`), `name`, `level`, `system_key`, `is_public`, `is_default`, `is_org_assignable` |
| `permissions` | el catálogo: `code` (`module.action` o `ui.*`), el módulo que lo declaró, `is_scoped` |
| `role_permissions` | qué rol tiene qué permiso, con su `scope` (`own` o `all`) |
| `tenshi_cache_versions` | sellos de versión, entre ellos `permissions` (se usa para la caché) |

**De dónde vienen los permisos.** Cada módulo **declara** sus permisos en `defineModule` ([módulos y generador](../core/modules-and-generator.md)). No hay una pantalla para inventar permisos a mano: el catálogo es la suma de los módulos.

```ts
export const invoiceModule = defineModule({
    name: "invoices",
    permissions: [
        // módulo + acciones: invoice.create, invoice.get_all ...
        { module: "INVOICE", actions: ["CREATE", "GET_ALL", "UPDATE"], description: "Manage invoices" },
        // una sola llave, dada al inicio solo al admin (grantTo: [] significa nadie salvo el super admin)
        { key: "invoice.approve", description: "Approve an invoice", grantTo: ["admin"] },
        // el admin para todas las filas, cada cliente solo para las suyas (scope "own")
        { module: "HABIT", actions: ["CREATE", "GET_ALL"], description: "Manage habits", grantTo: ["admin"], grantOwn: ["client"] },
        // el admin y el dueño de la empresa, y sus miembros para verlos (grantMembers)
        { module: "ORDER", actions: ["GET_ALL"], description: "See the orders", scope: "organization", grantTo: ["admin", "owner"], grantMembers: true },
    ],
});
```

**El seed** (`tenshi/rbac/RbacSeeder.ts`) corre al arrancar, en `npm run setup` y en `npm run migration:run`, bajo un lock con nombre para que varios procesos no choquen. **Solo agrega**: los tres roles del sistema, los permisos de cada módulo y las asignaciones. Un permiso que un administrador le quitó a un rol nunca vuelve; un módulo instalado más tarde le trae sus permisos al admin la primera vez que aparecen.

**Los roles del sistema:**

| Rol | Nivel | Notas |
|------|-------|-------|
| super admin (`SERVER.SUPER_ADMIN_ROLE`) | 100 | Tiene **todos** los permisos, sin filas (no puede perder ninguno). No se puede borrar ni bajar. |
| admin (`ROLES.ADMIN_ROLE`, por defecto `admin`) | 80 | Todos los permisos de los módulos salvo `role.manage` al principio. |
| client (`ROLES.CLIENT_ROLE`, por defecto `client`) | 10 | El rol **por defecto** al registrarse (`is_default`), público. |

**Comprobar un permiso.** Una ruta lo pide en el builder (`.requirePermission("invoice.approve")`) o, en rutas Express simples, con el middleware `requirePermission("invoice.approve")`. La comprobación corre en `GenericValidation.validateRole`, el único lugar por el que pasan todos los servicios.

```mermaid
flowchart TD
    A[petición con JWT] --> B[rol efectivo del token]
    B --> C{¿el rol tiene el permiso?}
    C -- no --> X[403]
    C -- sí --> D{¿scope?}
    D -- all --> OK[ejecuta la ruta]
    D -- own --> E{¿la ruta conoce el campo del dueño?}
    E -- no --> X
    E -- sí --> F[consulta limitada a las filas del usuario] --> OK
```

**Scope `own`.** El método del builder `.setOwnerField("user_id")` dice qué columna guarda al dueño. Con `own`, el listado, la lectura por id y la creación se limitan a las filas donde esa columna es el usuario. Si la ruta no tiene campo de dueño, la respuesta es `403`: la comprobación **falla cerrado** («fail closed»; es mejor negar que abrirlo todo). El generador escribe todo eso para una tabla donde cada persona tiene sus propias filas: [`--personal`](../core/modules-and-generator.md#de-quién-son-las-filas).

**Un rol de una empresa nunca alcanza las filas de todos.** Algunas tablas de la plataforma tienen dueño pero no empresa (`document`, `user_notification`). Cuando el rol que alguien tiene **dentro de una empresa** lleva un permiso `platform` de una de ellas con el scope `all` (el rol cliente tiene `document.get_all`), Tenshi lo limita a las filas de esa persona, y una ruta sin campo de dueño lo rechaza. Solo un rol de la plataforma alcanza las filas de todos.

**Las reglas de los niveles** (`tenshi/rbac/RoleGuard.ts`, comprobadas dentro de la transacción del cambio):

1. Nadie gestiona un rol, ni un usuario cuyo rol sea, de su **mismo nivel o mayor**. El super admin es la excepción.
2. Nadie da un permiso que no tiene, ni un **scope más amplio** (`own` -> `all`). Dar un rol es dar todos sus permisos, así que la misma regla aplica a `PUT /users/:id/role`.
3. Nadie cambia su propio rol, y solo un super admin da el rol de super admin.
4. Siempre hay **un super admin activo**: el cambio bloquea las filas de los super admins activos (`SELECT ... FOR UPDATE`), así que dos degradaciones al mismo tiempo no pueden dejar cero (`409 LAST_SUPER_ADMIN`). La misma regla cubre suspender, cerrar o borrar esa cuenta, incluido `DELETE /privacy/account`.
5. En [multi-tenant](multi-tenant.md), una organización mantiene un owner activo, y las reglas anteriores usan el rol que el actor tiene **dentro** de esa organización.
6. En multi-tenant, los roles `admin` y dueño son de las personas **de una empresa**: en la plataforma no abren nada, así que nadie los da ahí. `PUT /users/:id/role`, `/user/add` y `/user/edit` responden `403 company_role`; se dan dentro de la empresa, con una membresía o una invitación.

**La caché.** `PermissionService` guarda los roles en memoria. Cuando se hace un cambio, el proceso llama a `invalidate()` y mueve el sello `permissions`; los demás procesos comparan el sello cada `ROLES.CACHE_CHECK_SECONDS` (1 s) y en la práctica en cada petición autenticada ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)).

**Rutas** (`tenshi/builtin/role/routers/RbacRoutes.ts`):

| Ruta | Permiso |
|-------|------------|
| `GET /me/permissions` | cualquier JWT |
| `GET /roles`, `GET /roles/:code`, `GET /permissions` | `role.get_all`. Viene con `role.manage`, `role.assign` y `user.create`: nadie puede elegir un rol sin ver la lista |
| `POST /roles`, `PUT /roles/:code`, `DELETE /roles/:code`, `PUT /roles/:code/permissions` | `role.manage` |
| `PUT /users/:id/role` | `role.assign` |

**Quién ve qué rol.** `GET /roles` lista solo los roles globales de un nivel **menor que el de quien pide**, y `GET /roles/:code` de un rol del nivel de quien pide o más alto responde `404`, como si no existiera (el super admin ve todos). El dueño de una empresa (nivel 70) no ve `super_admin`, el rol admin ni su propio rol; el admin de plataforma ve los roles bajo su nivel. Es la misma regla que la de los roles de una empresa (`organization_role`) y la que decide quién gestiona un rol. Cada rol de la lista dice `can_assign`: si quien pide puede darlo a una cuenta de la plataforma (reglas 1 a 3 y 6), para que una pantalla ofrezca solo lo que va a funcionar. Un front end no necesita esta lista para nombrar el rol de un usuario: `GET /user/get_all` y `GET /user/get` responden `role_name` (en el idioma de `Accept-Language`) y `can_manage` (si quien pide puede cambiar esa cuenta). El viejo `GET /role/get_all` de Tenshi 1.x sigue funcionando y sigue la misma regla.

**Config.** `ROLES.ADMIN_ROLE` (`admin`), `ROLES.CLIENT_ROLE` (`client`; el archivo de ejemplo usa `CUSTOMER`) y `ROLES.CACHE_CHECK_SECONDS` (`1`); todas en vivo. Define `ROLES.CLIENT_ROLE` **antes del primer arranque** si ya tienes un rol público. Ver [la referencia de configuración](../CONFIGURATION.md).

**Si vienes de Tenshi 1.x.** Los roles antes vivían en `roles.json`. Ese archivo ya no se lee. Para traerlo una sola vez: `npm run roles:import -- ./roles.json`. Valida el archivo antes de tocar la base de datos, muestra el plan, te pide escribir `import roles` y solo **agrega** roles (nivel 50), permisos y asignaciones; nunca quita ni cambia lo que existe, y correrlo dos veces no agrega nada. Ver [UPGRADING](../UPGRADING.md).

**El alcance de un permiso (2.1).** Cada permiso dice hasta dónde llega: `scope: "platform"` (toda la aplicación: todas las organizaciones, los catálogos, la auditoría) o `scope: "organization"` (dentro de la organización activa). Se declara en `defineModule` (`permissions: [{ key: "order.refund", scope: "organization" }]`) y se guarda en `permissions.scope`; `GET /permissions` lo muestra. Sin declararlo, un permiso de un módulo que declara `tenantEntities` es `organization` (sus filas ya pertenecen a una organización) y cualquier otro es `platform`: seguro por defecto. No cambia nada en modo single. En modo multi-tenant el rol `admin` es el administrador de una organización: nivel 60 (debajo de su dueño, 70), marcado `is_org_assignable`, y tiene solo permisos `organization`, más los permisos del rol client (debe tenerlos para poder darlo). El super admin es el único rol sembrado con permisos `platform`. Qué alcance tiene cada permiso incluido:

| Alcance | Permisos |
|---------|----------|
| `platform` | `user.*`, `audit.get_all`, `role.manage`, `role.assign`, `session.*`, `organization.get_all`, `plan.*`, `plan_price.*`, `coupon.*`, `subscription.*` (regalar o alargar un plan), `credits.*`, `credit_pack.*`, `ai_credit_rate.*`, `credit_action_price.*` (cuánto cuesta cada acción en créditos), `cache.*`, `job.*`, `payment.*`, `embeddings.*`, `ai_prompt.*`, `mcp.*`, `document.*`, `notification.*`, `ui.audit`, `ui.roles`, `ui.sessions`, el resto de los módulos sin entidades de tenant |
| `organization` | `organization.update`, `organization.invite`, `organization.member_read`, `organization.member_manage`, `organization.billing`, `ui.organizations`, `role.get_all`, `ai.*`, `rag.*`, `upload.*`, `webhook.manage` |
| `organization`, solo el dueño | `organization.close`, `organization.transfer` |

`GET /me/context` responde el rol, sus permisos (clave y alcance `all` u `own`) y las claves `ui.*` de la sesión en una sola llamada (la misma fuente que `GET /me/permissions`). Su `role` trae `code`, `name`, `description`, `level` y `system_key`: `name` y `description` llegan en el idioma de `Accept-Language` para los roles que trae Tenshi, y tal como se escribieron para un rol que creó una empresa; `description` es `null` cuando el rol no tiene, y entonces la web escribe su propio texto (el menú de la cuenta y el perfil lo usan para explicar el rol).


### 3.1 Nombres para las personas

Un permiso de `defineModule` puede llevar `texts: { en: { name, description }, es: { name, description }, "pt-BR": ... }`, una entrada por idioma (nombre de hasta 80 caracteres, descripción de hasta 500; el arranque falla si es más largo). `GET /permissions` responde por cada permiso `name` y `description` (en el idioma de `Accept-Language` cuando está [activo](i18n.md), si no en el de por defecto), el `texts` completo (cada idioma activo; lo que falta lleva el texto en inglés), su `scope` y `is_ui`, para que la pantalla que edita roles muestre palabras en vez de claves. Los textos nunca están en la tabla `permissions`: los 131 permisos de Tenshi tienen los suyos en `tenshi/data/json/i18n/permissions.<language>.json`, y los de tus módulos están en su `defineModule`, donde los escribe el generador ([Nombres para las personas](../core/modules-and-generator.md#nombres-para-las-personas-labels-y-texts)). Lo que declara un módulo gana sobre los archivos. Un permiso sin ningún texto responde `name: null` y la pantalla muestra la clave.

**Los roles que trae Tenshi.** El super admin, el admin, el cliente y el dueño de una empresa también responden su `name` y su `description` en el idioma de la petición, en cada lugar donde aparece un rol (`GET /roles`, los miembros, las invitaciones, `GET /me/context`, la consola de la plataforma). Sus textos están en `tenshi/data/json/i18n/roles.<language>.json`. Un ejemplo con el rol de dueño:

| Qué pasó | Una persona en español lee | Una persona en inglés lee |
|---|---|---|
| Nadie lo cambió | Dueño de la empresa | Company owner |
| El super admin lo renombró «Founder» | Founder | Founder |

- **El primer texto que escribes hace tuyo el rol.** La columna `roles.texts_key` dice qué textos de Tenshi muestra un rol; un cambio la vacía y desde ahí el rol sale como lo escribiste, igual para todos. Si cambias solo el nombre, la descripción queda como la estabas leyendo.
- **El rol de las cuentas que se registran (`client`) se lee según la forma del SaaS.** En `multi` es un **Miembro** (Member, Membro, メンバー, 成员): una persona que trabaja en una empresa. En `single` es un **Cliente**: alguien que usa tu SaaS. Solo cambian las palabras, nunca el código.
- **Guardar el formulario sin un cambio no cuenta**, en ningún idioma: la pantalla puede devolver lo que mostró.
- **Un rol que creaste** siempre sale como lo escribiste. También uno importado de un `roles.json` de 1.x («Customer»): esas son tus palabras, no las de Tenshi.
- Los códigos (`admin`, `owner`...) nunca cambian con el idioma: tu código compara códigos, nunca nombres.

#### Miembro o Cliente: un rol, dos nombres

El rol que recibe toda persona nueva (código `client`, nivel 10) tiene el mismo código, los mismos permisos y el mismo nivel en todas partes. Solo cambia la palabra en pantalla, según la forma del SaaS:

| Tu SaaS | Ejemplo | Quién lo tiene | En pantalla | Por qué |
|---|---|---|---|---|
| Con empresas (`multi`, B2B) | Un sistema de pedidos para panaderías | Una persona del equipo de una panadería que atiende pedidos y no administra nada | **Miembro** | Trabaja dentro de una empresa. El cliente del SaaS es la empresa, y paga su dueño. |
| Sin empresas (`single`, B2C) | Una app de recetas | Quien se registra y usa la app | **Cliente** | Usa el SaaS y lo paga por su cuenta. No hay equipo. |

**¿Por qué no «Cliente» dentro de una empresa?** Porque ahí «cliente» ya significa otra cosa:

- en una agencia, un **cliente** es una empresa a la que la agencia atiende (una cafetería que cuida una agencia de marketing);
- en el chat para tus clientes, un **cliente** es el cliente de tu cliente: alguien que escribe en el sitio de la panadería y no tiene cuenta.

Si una persona del equipo de la agencia leyera «Cliente» junto a su nombre, nadie sabría si es del equipo o una empresa atendida. Por eso, dentro de una empresa, el rol es **Miembro**.

**Lo que nunca cambia:** el código (`client`), sus permisos y su nivel; el código compara códigos, nunca nombres. El super admin, o una empresa con roles propios, puede renombrarlo («Cajero», «Vendedor»): desde ahí se lee como lo escribieron.


### 3.2 Roles por empresa

En modo `multi` con `TENANCY.ORG_CUSTOM_ROLES` encendido, cada empresa puede cambiar **su propia copia** de los roles y crear roles propios. Apagado (el valor por defecto), los miembros trabajan con las plantillas y **no se borra nada**: al encenderlo otra vez vuelven los roles de la empresa.

- **Plantillas y copias.** Un rol global marcado `org_editable` (al principio los roles `client` y `admin`; solo el super admin cambia la marca; el rol owner nunca) es una *plantilla*. La primera edición de una empresa crea **su copia**: el mismo `code` (así sus miembros conservan el rol y reciben la versión de la empresa) y `based_on` = la plantilla. Su nombre y su descripción empiezan como los de la plantilla, también en el idioma de cada persona, hasta que la empresa escriba los suyos. `POST /organization_role/reset?code=` borra la copia: vuelve la plantilla.
- **Roles propios.** `POST /organization_role/add { code, name, level, description?, permissions? }`: nivel **11 a 59** (debajo del admin, sobre el miembro), hasta 50 por empresa (`409 roles_limit`; las copias de las plantillas no cuentan), con un código que no sea uno global (`409 code_taken`). Un rol propio se puede dar a miembros e invitaciones.
- **Un código por empresa.** El índice único es `(scope_key, code)`, donde `scope_key` es una columna generada: el id de la empresa, o `''` en los roles globales (MariaDB trata `NULL` como valores distintos, así que la columna hace real la regla).
- **Rol efectivo.** `PermissionService.effectiveRole(code, organizationId)`: la versión de la empresa si el interruptor está encendido, si no la plantilla; un rol de empresa sin plantilla cae a `based_on` o a `TENANCY.MEMBER_ROLE`. Los roles de cada empresa se guardan en caché (LRU de 500) y siguen el sello `roles:<id>` (y `permissions`): un cambio en una empresa mueve solo su sello, en la misma transacción.
- **Rutas** (`/organization_role`): `GET get_all` y `GET get?code=` (`organization.member_read`); `GET permissions` (los permisos que un rol de empresa puede tener, con `can_give`), `POST add`, `PUT edit?code=`, `POST reset?code=`, `DELETE delete?code=` (`organization.role_manage`). Un borrado responde `409 role_in_use` mientras un miembro, una invitación que todavía se puede aceptar o la agencia que colabora tenga el rol (una invitación vencida no lo retiene), y se lleva la regla de [acceso del equipo](multi-tenant.md#37-agencias-espacios-de-cliente) de ese rol; cada cambio queda auditado (`organization.role_created`, `role_updated`, `role_reset`, `role_deleted`) y toma la fila de la empresa con `FOR UPDATE`, así que dos ediciones a la vez se hacen una tras otra.
- **No toda empresa tiene todos los roles.** Solo hacen falta los roles owner y miembro. La plantilla admin es opcional (la plataforma deja de ofrecerla con `is_org_assignable = 0`), y cada empresa crea solo los roles que necesita: una empresa puede funcionar con un owner, un rol de soporte y miembros, y el owner es su super admin.
- **Lo que ve cada persona.** La lista y el detalle muestran solo los roles **por debajo del nivel de quien pregunta, y su propio rol**. Un rol de su nivel o superior no aparece y todas las rutas responden `404 not_found` por él, como si no existiera: un admin ni siquiera ve el rol owner, y la jerarquía de la empresa queda privada. La pantalla de roles es para quien tiene `organization.role_manage` (por defecto solo el owner); los demás usan la lista solo para elegir un rol que pueden dar.
- **Las reglas (nadie sube).** Quien actúa cambia solo roles **por debajo de su nivel** (un admin nunca toca el rol admin ni a otro admin: `403 forbidden_level`; los roles de arriba responden `404`; el rol owner no se edita, ni siquiera el owner: `403 not_editable`). Un permiso que alcanza toda la plataforma nunca entra en un rol de empresa (`403 platform_permission`), y nadie da un permiso que no tiene, ni con un alcance más amplio (`403 permission_not_held`, `scope_not_held`); quitar permisos siempre se puede.
- **`organization.role_manage`.** El owner siempre lo tiene. Puede dárselo al admin editando la copia de la empresa del rol admin; el admin entonces edita solo roles por debajo de 60.

Por qué se hizo así y qué más se consideró: [ADR 0021](../adr/0021-roles-per-company.md).

### 3.3 Reparar el rol admin de una base multi-tenant

Si una base ya es `multi` y el rol admin todavía tiene nivel 80 o permisos del alcance de plataforma (el arranque avisa con `adminRoleProblems`), corre `npm run tenancy:repair-roles` (`:prod` después del build). Deja el rol admin como dice `multi` (nivel 60, `is_org_assignable`, sin permisos que alcancen toda la plataforma, y con los permisos de client y admin que necesita para darlos), después de una copia de `roles` y `role_permissions` y de la confirmación escrita `repair roles`. No borra ningún rol ni usuario, queda auditado (`role.permissions_changed`, `via: "tenancy:repair-roles"`) y una segunda corrida no cambia nada. Un rol que **no** es el super admin puede conservar a propósito permisos de plataforma como `subscription.get_all`: usado fuera de toda empresa alcanza las suscripciones de todas las empresas (dentro de una empresa no). Lo mismo vale para `subscription.metrics_read` (alcance `platform`), el permiso de `GET /subscriptions/metrics`, las métricas de negocio (MRR, churn, ingresos). Está aparte de `subscription.get_all` porque listar suscripciones no necesita mostrar los ingresos; el admin lo recibe por defecto y un rol de una empresa nunca puede tenerlo. Ver [multi-tenant](multi-tenant.md) y [facturación 3.8](billing.md).

### 3.4 Reglas en cascada para agencias

Con `TENANCY.SUB_ACCOUNTS` encendido, una agencia asigna **sus roles a roles dentro de los espacios de sus clientes** ([Multi-tenant 3.7](multi-tenant.md#37-agencias-espacios-de-cliente)). El rol se **resuelve cuando la persona entra**, a partir del rol de agencia, una regla y un alcance (`all` o `assigned`); nunca se guarda en `organization_members`. La escalera lo protege:

- Una regla nunca da el rol **dueño**, ni un rol del nivel del autor o superior, ni un permiso que el autor no tenga. El rol de origen debe estar por debajo del nivel del autor (el dueño puede mapear el rol dueño).
- Una regla con alcance `all` exige el permiso `organization.client_manage` con alcance `all`.
- Un rol dado del lado del cliente nunca cambia a una persona de la agencia.
- Después de un traspaso el cliente puede dejar a la agencia como colaboradora con un rol (nunca dueño); la persona recibe entonces el rol de la regla solo si no da nada más que el rol del colaborador (un nivel que no lo supera y ningún permiso que le falte); si no, el rol del colaborador.
- El nuevo dueño de un espacio de cliente es uno de sus miembros activos y, igual que el nuevo dueño de `POST /organization_member/{id}/transfer_ownership`, cuenta como una empresa más contra `TENANCY.MAX_OWNED_ORGANIZATIONS` (`409 organization_limit`; el super admin no tiene tope).

Permisos nuevos (módulo `organizations`): `organization.client_read` y `organization.client_manage` (admin y dueño), `organization.client_transfer` (dueño).

## 4. Por qué se hizo así

- **Un rol por usuario.** Varios roles por usuario volverían ambigua cada comprobación: qué `role` va en el JWT, qué nivel cuenta para la anti-escalada, qué rol muestra la auditoría. Una combinación de permisos es simplemente **otro rol**, creado en una sola petición. Costo: no existe «el usuario es soporte y facturación a la vez». Si lo necesitas más adelante, se puede agregar una tabla `user_roles`; `PermissionService.rolesOf()` es el único lugar que cambiaría. Ver [ADR 0002](../adr/0002-one-role-per-user.md).
- **Niveles más permisos, no solo permisos.** Los permisos dicen *qué* puede hacer un rol; los niveles dicen *quién puede gestionar a quién*. Sin niveles, un admin con `role.manage` podría crear un rol con más poder que el suyo.
- **Base de datos, no un archivo.** Un archivo JSON necesita un despliegue y no se puede cambiar de forma segura desde varios procesos. Una tabla con un sello de versión se puede cambiar en vivo y queda auditada. Descartado: mantener `roles.json` como segunda fuente de verdad (dos fuentes siempre terminan en desacuerdo).
- **El seed solo agrega.** Si reaplicara los valores por defecto en cada arranque, un administrador nunca podría quitar un permiso.
- **`own` falla cerrado.** Un permiso «solo lo mío» en una ruta que no sabe qué es «lo mío» se convertiría en silencio en «lo de todos». Tenshi responde `403`.
- **Los módulos declaran sus permisos** (no una lista central), como parte de «el módulo es la única fuente de verdad» ([ADR 0008](../adr/0008-modules-as-single-source-of-truth.md)).

## 5. Qué protege

- **Escalada de privilegios**: las cuatro reglas de arriba; el ataque típico es «un admin con `role.manage` se hace a sí mismo super admin».
- **Condiciones de carrera**: la comprobación del último super admin bloquea filas dentro de la transacción (ver [transacciones y concurrencia](../core/transactions-and-concurrency.md)). Dos degradaciones en paralelo dejan uno.
- **Permisos desactualizados**: los tokens de un usuario cuyo rol cambió terminan de inmediato; los otros procesos ven los permisos nuevos mediante el sello, no después de un tiempo de espera.
- **IDOR** (leer la fila de otro usuario adivinando su id): el scope `own` agrega el dueño a la consulta.
- **Errores**: los roles del sistema no se pueden borrar; un rol con usuarios no se puede borrar (`409`); una llave de permiso desconocida se rechaza (`400`) con una pista hacia `GET /permissions`.
- **Auditoría**: `role.created`, `role.updated`, `role.deleted`, `role.permissions_changed` y `user.role_changed` son eventos de seguridad, escritos **incluso cuando** `AUDIT.ENABLED` es false.

## 6. Estudia las pruebas

| Archivo | Qué buscar |
|------|----------|
| `test/unit/Rbac.test.ts` | `The rules of the levels (RoleGuard)`: `nobody manages its own level or higher, except the super admin` y `nobody gives a permission it does not have, nor a wider scope (anti-escalation)`; en `requirePermission and the scope "own"`, `a role with the scope "own" only reads, changes and creates its own rows; a route without an owner field refuses it`. |
| `test/e2e/RbacSessions.e2e.test.ts` | `GET /me/permissions: the role, its permissions and its "ui.*" keys`, `the super admin creates a role, sets its permissions and gives it to a user (whose old tokens stop)`, `escalation attempts answer 403: levels, permissions not held, own role, the super admin role`, `the last active super admin cannot be deleted, deactivated or erase its account; another one can`. |
| `test/integration/RbacAndSessions.test.ts` | `the start seeded the system roles and the permissions of the modules; a second seed adds nothing`, `a permission of a module installed later goes to the admin role, and a permission taken away is never given back`, `the last super admin: two demotions at the same time leave one`, `the cache of the permissions: another process sees a change when the stamp "permissions" moves`, y `roles:import adds the roles and permissions of a 1.x roles.json once...`. |
| `test/unit/RolesFromModules.test.ts` | Una base de datos nueva recibe los mismos roles y permisos a partir de los módulos (sin `roles.json`). |
| `test/e2e/OrganizationRoles.e2e.test.ts` | Roles por empresa: la copia de una plantilla y el reset, roles propios (niveles 11 a 59), `organization.role_manage` (el owner se lo da al admin, que edita solo por debajo de 60), los intentos de escalada (el owner, otros admins, un permiso que no tiene, un permiso de la plataforma), lo que ve cada persona (los roles de arriba responden 404), dos ediciones al mismo tiempo y el interruptor apagado. |
| `test/unit/RoleTexts.test.ts`, `test/e2e/RoleTexts.e2e.test.ts` | Los roles que trae Tenshi en el idioma de la petición; un texto escrito por una persona sale igual para todos; guardar sin cambios no cuenta; la copia de una empresa. |

## 7. Para entrevistas

**P:** ¿Cuál es la diferencia entre autenticación y autorización, y dónde vive cada una en Tenshi?
**R:** La autenticación prueba la identidad (el módulo `auth`, JWT). La autorización decide qué puede hacer esa identidad (el módulo `roles`: rol, nivel, permisos con scope). El JWT lleva el código del rol; los permisos se leen de la base de datos (con una caché).

**P:** ¿Qué es la escalada de privilegios y cómo se previene?
**R:** Es obtener más poder del que te dieron. Tenshi usa niveles (nadie gestiona un rol de su nivel o mayor), una regla de «no des lo que no tienes» para permisos y scopes, ninguna auto-promoción, y solo un super admin da el rol de super admin. Todo se comprueba dentro de la transacción del cambio.

**P:** ¿Cómo garantizas que siempre haya un super admin aunque lleguen dos peticiones al mismo tiempo?
**R:** El cambio corre en una transacción y primero ejecuta `SELECT ... FOR UPDATE` sobre las filas de los super admins activos. La segunda petición espera, luego ve que solo queda uno y recibe `409`.

**P:** ¿Por qué un rol por usuario?
**R:** Un solo rol mantiene sin ambigüedad el JWT, los niveles, la auditoría y las reglas. Un conjunto mixto de poderes es simplemente otro rol. El costo es no tener múltiples roles; el punto de extensión es `rolesOf()`.

**P:** ¿Qué hace el scope `own` y por qué responde 403 cuando la ruta no tiene campo de dueño?
**R:** Limita la consulta a las filas de quien llama. Si la ruta no puede decir qué columna es el dueño, no aplicar nada mostraría las filas de todos, así que falla cerrado.

## 8. Pruébalo tú

Las reglas son funciones puras, así que la prueba unitaria no necesita base de datos:

```bash
npx jest test/unit/Rbac.test.ts
```

Observa `nobody gives a permission it does not have, nor a wider scope (anti-escalation)` y `a role with the scope "own" only reads, changes and creates its own rows; a route without an owner field refuses it` en la lista de pruebas que pasan.

Después, con la app corriendo (`npm run dev`) y el super admin de ejemplo de `tenshi-config.json`: crea el rol `support` como arriba, dale `document.get_all` y llama a `GET /roles/support` para ver sus permisos. Por último prueba `PUT /roles/support` con `{ "level": 100 }` como admin normal: debes recibir `403`.

---
**Anterior:** [Autenticación de dos factores (2FA)](two-factor.md) · **Siguiente:** [Transacciones y concurrencia](../core/transactions-and-concurrency.md) · **Índice:** [Índice de la documentación](../README.md)
