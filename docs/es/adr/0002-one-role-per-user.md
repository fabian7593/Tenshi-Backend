# 0002. Un solo rol por usuario

> English: [docs/en/adr/0002-one-role-per-user.md](../../en/adr/0002-one-role-per-user.md)

**Estado:** aceptada

## Contexto

Tenshi 2.0 movió los roles y permisos de un archivo JSON a la base de datos. La pregunta era si un usuario puede tener **varios** roles (una tabla `user_roles`) o **uno** (`users.role_code`). Muchas cosas ya dependen de «el rol del usuario»: el claim `role` del JWT, las reglas de dueño por rol, `TWO_FACTOR.REQUIRED_ROLES`, los «feature flags» (interruptores de función) por rol, el rol del actor en el registro de auditoría y la comprobación de administrador de los webhooks.

## Decisión

Un usuario tiene **un solo rol**, guardado en `users.role_code`.

- Un rol es un conjunto de permisos (claves `module.action`, con alcance `own` o `all`). Una combinación especial de permisos es simplemente un rol personalizado, creado en una sola petición.
- Los roles tienen **niveles** (por ejemplo super admin, admin, owner, client). Con un solo rol, el nivel de un actor no es ambiguo, lo que mantiene simples las reglas de anti-escalada de privilegios: nadie puede dar un rol cuyos permisos no tiene él mismo.
- El super admin tiene todos los permisos de forma implícita, así que un módulo nuevo nunca obliga a editar el rol del super admin.
- La comprobación por petición es una búsqueda por código de rol (en caché de memoria, invalidada por [version stamps](0015-cross-process-invalidation-stamps.md)).
- En modo multi-tenant (varias organizaciones), el rol *dentro de una organización* vive en la membresía (`organization_members.role_code`), no en una segunda lista de roles del usuario.

## Alternativas consideradas

- **Varios roles por usuario (`user_roles`).** Es más flexible, pero cada punto anterior se vuelve ambiguo (¿gana el nivel más alto?, ¿los permisos son la unión?) y la anti-escalada es más difícil de demostrar. Si algún día hace falta, se puede añadir sin romper nada: la función de roles efectivos devolvería la unión y el nivel sería el máximo.
- **Permisos asignados directamente a los usuarios.** Máxima flexibilidad, pero inmanejable a escala e imposible de revisar.

## Consecuencias

- Autorización simple y auditable: una búsqueda y un nivel.
- Una persona que necesita «client + algunas cosas de admin» necesita un rol personalizado (costo: más roles que mantener).
- Pasar a varios roles más adelante es posible, pero tocaría el claim del JWT y las reglas de arriba.

## Guías y pruebas relacionadas

- [Roles y permisos](../modules/roles-and-permissions.md), [Multi-tenant](../modules/multi-tenant.md), [ADR 0018](0018-tenant-filter-fails-closed.md)
- `test/unit/Rbac.test.ts`, `test/integration/RbacAndSessions.test.ts`, `test/e2e/RbacSessions.e2e.test.ts`
