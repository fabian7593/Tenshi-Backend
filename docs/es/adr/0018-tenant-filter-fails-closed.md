# 0018. El filtro de tenant falla cerrado

> English: [docs/en/adr/0018-tenant-filter-fails-closed.md](../../en/adr/0018-tenant-filter-fails-closed.md)

**Estado:** aceptada

## Contexto

En modo multi-tenant (varias organizaciones), un error que olvide el filtro de tenant filtra los datos de una organización hacia otra. El framework debe hacer que el comportamiento seguro sea el predeterminado y que el peligroso sea explícito.

## Decisión

- El filtro es un **alcance («scope») de `GenericRepository`**, el mismo mecanismo que la regla de dueño. La organización vive en un `AsyncLocalStorage` (`tenshi/tenancy/TenantContext.ts`), que se fija a partir del token en cada petición. Las entidades de un módulo que pertenecen a una organización se listan en `tenantEntities`.
- **Falla cerrado («fail closed»).** En modo multi, si no hay organización en el contexto, una consulta de tenant se **rechaza**; no devuelve todo. No hay una salida implícita: **ni siquiera el super admin** ve otras organizaciones a menos que entre a una (`POST /me/organization`, con auditoría) o que el código use `withoutTenant("reason")`, que es explícito y auditado.
- Los trabajos («jobs») y los suscriptores de la cola corren sin una petición, así que deben usar `runWithTenant(<organization>)` o `withoutTenant("reason")`; de lo contrario fallan (cerrado) al tocar una entidad de tenant.
- Una consulta directa (`getRepository()`, `query()`, SQL escrito a mano) sobre una entidad de tenant **no** pasa por el filtro: debe añadir `this.tenantWhere()` por su cuenta. `createQueryBuilder()` en el repositorio genérico se niega, como recordatorio.
- Las cachés y las llaves de los datos de tenant incluyen la organización (`currentOrganizationId()`).
- Salir de una organización o cambiar de organización abre una **sesión nueva**, así que una sesión y sus tokens pertenecen a una sola organización; quitar a alguien cierra sus sesiones de esa organización.
- Una organización cerrada no se borra; sus filas permanecen y nadie puede entrar.

## Alternativas consideradas

- **Filtrar por defecto, con una bandera `unscoped`.** Un solo error de escritura lo evita.
- **Seguridad a nivel de fila («row-level security») en la base de datos.** Es fuerte, pero MariaDB no la tiene y ataría el framework a un motor.
- **Un esquema o una base de datos separados por tenant.** Aislamiento fuerte; operaciones pesadas ([ADR 0003](0003-same-schema-single-and-multi-tenant.md)).

## Consecuencias

- El código de la aplicación que use SQL directo sobre tablas de tenant debe acordarse del filtro (lo revisan las pruebas y las reglas de la guía).
- El código en segundo plano debe nombrar su tenant o declarar el motivo por el que cruza tenants.
- Dos pestañas en organizaciones distintas no pueden coexistir (el segundo cambio cierra la primera sesión).

## Guías y pruebas relacionadas

- [Multi-tenant (organizaciones)](../modules/multi-tenant.md), [Facturación](../modules/billing.md), [ADR 0002](0002-one-role-per-user.md)
- `test/unit/Tenancy.test.ts`, `test/integration/Tenancy.test.ts`, `test/e2e/BillingMulti.e2e.test.ts`, `test/e2e/CreditsMulti.e2e.test.ts`
