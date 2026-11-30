# 0003. El mismo esquema en modo single y multi-tenant

> English: [docs/en/adr/0003-same-schema-single-and-multi-tenant.md](../../en/adr/0003-same-schema-single-and-multi-tenant.md)

**Estado:** aceptada

## Contexto

Tenshi puede funcionar para un solo cliente (`TENANCY.MODE = "single"`) o para muchas organizaciones (`"multi"`). La pregunta era si los dos modos deben tener esquemas de base de datos distintos (columnas de tenant solo cuando multi está activo) o el mismo esquema.

## Decisión

**El esquema es idéntico en ambos modos.**

- Las entidades que pertenecen a una organización (declaradas en `tenantEntities` del módulo) siempre tienen una columna `tenant_id` que acepta nulos.
- El módulo `organizations` (organizaciones, miembros, invitaciones) viene activo por defecto, pero solo *funciona* con `TENANCY.MODE = "multi"` (sus rutas responden 404 en modo single). Sus tablas existen en los dos modos.
- Pasar de single a multi es un **cambio de datos**, no de esquema: `npm run tenshi tenancy to-multi` crea la organización por defecto y las membresías, y después cambias el modo y reinicias. El modo queda fijo durante toda la vida de un proceso.
- En modo single el filtro de tenant está apagado y nada cambia para la aplicación.

## Alternativas consideradas

- **Esquemas distintos por modo** (columnas de tenant añadidas por una migración al activar multi). Tablas más baratas en modo single, pero la diferencia de esquema dependería de una configuración, las pruebas necesitarían dos bases de datos y el cambio sería una migración riesgosa.
- **Una base de datos o un esquema por tenant.** Es el aislamiento más fuerte, pero el manejo de conexiones, las migraciones y las consultas de administración entre tenants se vuelven mucho más pesados.

## Consecuencias

- Un solo conjunto de migraciones y una sola base de datos de pruebas para ambos modos.
- Un pequeño costo de almacenamiento: una columna que acepta nulos y un índice en las tablas de tenant, incluso en modo single.
- El primer paso a multi necesita un comando confirmado, y las filas sin organización quedan invisibles en modo multi hasta que se ejecute.
- Las tablas de la aplicación deben declarar sus entidades de tenant para ser filtradas ([ADR 0018](0018-tenant-filter-fails-closed.md)).

## Guías y pruebas relacionadas

- [Multi-tenant (organizaciones)](../modules/multi-tenant.md), [Arquitectura](../ARCHITECTURE.md#5-multi-tenant)
- `test/unit/Tenancy.test.ts`, `test/integration/Tenancy.test.ts`, `test/e2e/BillingMulti.e2e.test.ts`
