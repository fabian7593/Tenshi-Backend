# 0021. Roles por empresa: las plantillas se copian en la primera edición

> English: [docs/en/adr/0021-roles-per-company.md](../../en/adr/0021-roles-per-company.md)

**Estado:** aceptada

## Contexto

En modo multi-tenant todas las empresas usaban los mismos roles globales (dueño, admin, miembro). Los SaaS de equipos (gestores de tareas, alojamiento de código, chat) dejan que cada empresa ajuste lo que pueden hacer sus admins y miembros, y muchas veces que cree roles propios. Eso trae dos riesgos: un cambio en una empresa nunca debe llegar a otra, y editar roles nunca debe servir para escalar (un admin dándose más de lo que tiene, o tocando al dueño).

## Decisión

- Los roles globales son **plantillas**. Una plantilla marcada `org_editable` la puede editar una empresa: **la primera edición crea la copia de la empresa** (mismo código, `based_on` = la plantilla, `organization_id` = la empresa). Los miembros conservan su código de rol, así que a nadie se le reasigna nada: simplemente reciben la versión de la empresa. `reset` borra la copia y vuelve a aplicar la plantilla.
- Una empresa también puede crear **roles propios**, en los niveles 11 a 59 (entre el miembro, 10, y el admin, 60), como máximo 50.
- **La escalera:** dueño 70 (el super admin de la empresa), admin 60, roles propios 11 a 59, miembro 10. La regla de oro: **nadie actúa sobre un rol o una persona de su nivel o superior, y nadie da un permiso que no tiene** (con un alcance al menos igual de amplio). Un rol de empresa solo tiene permisos del área `organization`, nunca de la plataforma. El rol de dueño nunca es editable.
- No toda empresa tiene todos los roles: solo hacen falta el dueño y el miembro; la plantilla admin es opcional y cada empresa crea solo los roles que necesita.
- **Lo que ve una persona:** los roles por debajo de su nivel y su propio rol. Un rol de su nivel o superior no aparece, y todas las rutas responden `404` por él, como si no existiera: la jerarquía de la empresa queda privada (la misma respuesta que un rol de otra empresa, así que probando códigos no se aprende nada).
- El permiso es `organization.role_manage`: el dueño lo tiene y puede dárselo al admin, que entonces solo edita roles por debajo de 60.
- El rol efectivo es `PermissionService.effectiveRole(code, organization)`: la versión de la empresa cuando la tiene, si no la plantilla. Se guarda en caché por empresa (como máximo 500 empresas en memoria; sale primero la menos usada) y sigue la marca `roles:<organization>` ([ADR 0015](0015-cross-process-invalidation-stamps.md)), así que un cambio en una empresa no vacía la caché de las demás.
- Unicidad por empresa: la columna generada `scope_key` (el id de la empresa, o `''` para las plantillas) con `UNIQUE(scope_key, code)`.
- Cada cambio bloquea la fila de la empresa (`SELECT ... FOR UPDATE`): dos cambios al mismo tiempo se aplican uno después del otro. Cada uno queda en la auditoría (`organization.role_*`).
- El interruptor `TENANCY.ORG_CUSTOM_ROLES`: apagado, los cambios responden `409 custom_roles_disabled`, los miembros trabajan con las plantillas y **no se borra nada**; al encenderlo de nuevo, vuelven los roles de la empresa.

## Alternativas consideradas

- **Cada empresa recibe una copia completa de todos los roles al crearse.** Lecturas simples, pero un arreglo de una plantilla nunca llega a las empresas, y cada cambio de plantilla necesita migrar N copias.
- **Ajustes por empresa** (una tabla de «+permiso / −permiso» sobre la plantilla). Menos filas, pero el rol efectivo se vuelve una mezcla difícil de revisar y de explicar en una pantalla.
- **Tablas de roles separadas para las empresas.** Aislamiento fuerte, pero dos caminos de código para el mismo concepto.
- **Varios roles por miembro.** Ver [ADR 0002](0002-one-role-per-user.md): vuelve ambiguos el nivel y las reglas contra la escalada.

## Consecuencias

- Un cambio en una plantilla llega a todas las empresas que no la copiaron; una empresa que la copió conserva su copia hasta que la restablece (la pantalla la muestra como «personalizada»).
- Una entrada de caché y una marca por empresa activa (memoria acotada).
- Algunas peticiones son imposibles a propósito: un admin no puede editar el rol de admin, ni siquiera la copia de su propia empresa; solo el dueño puede.

## Guías y pruebas relacionadas

- [Roles y permisos](../modules/roles-and-permissions.md), [Multi-tenant](../modules/multi-tenant.md), [ADR 0002](0002-one-role-per-user.md), [ADR 0015](0015-cross-process-invalidation-stamps.md), [ADR 0018](0018-tenant-filter-fails-closed.md)
- `test/e2e/OrganizationRoles.e2e.test.ts`, `test/unit/OrganizationRoleValidations.test.ts`, `test/integration/RbacAndSessions.test.ts`, `test/unit/Tenancy.test.ts`
