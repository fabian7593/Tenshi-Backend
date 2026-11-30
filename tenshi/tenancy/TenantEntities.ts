import { EntitySchema } from "typeorm";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";

/*
    Which entities belong to an organization (multi-tenant). Each module declares them
    in defineModule (tenantEntities: [Order] -> the column "tenant_id"; or { entity, column }).
    GenericRepository asks here which column to fill and filter.
*/

/** The name of an entity target (a class, an entity name or an EntitySchema). */
export function entityNameOf(target: unknown): string {
    if (typeof target === "function") return target.name;
    if (typeof target === "string") return target;
    if (target instanceof EntitySchema) return String(target.options.name);
    return String((target as any)?.name ?? "entity");
}

/** The tenant column of [target] ("tenant_id"), or null when its rows are shared by every organization. */
export function tenantColumnOf(target: unknown): string | null {
    const name = entityNameOf(target);
    const found = moduleRegistry.tenantEntities().find(item => item.entity === target || entityNameOf(item.entity) === name);
    return found ? found.column : null;
}
