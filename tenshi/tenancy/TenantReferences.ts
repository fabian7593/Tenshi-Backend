import { EntityManager, EntityTarget, FindOptionsWhere, In } from "typeorm";
import { tenantColumnOf } from "tenshi/tenancy/TenantEntities";

/*
    A row of an organization that points to a row of another one (an appointment with the service of another company).

    The foreign key of the database only checks that the id exists, whoever it belongs to. GenericRepository calls this before
    it saves: every foreign key that points to a tenant entity must name a row of the SAME organization. The answer is the one of
    an id that does not exist (400 invalid_reference), so nobody learns which ids another organization has.
*/

/** The error the engine gives for an id that does not exist: DatabaseErrorCodes.ts turns both into "invalid_reference". */
export class TenantReferenceError extends Error {
    readonly code = "ER_NO_REFERENCED_ROW_2";

    constructor(entity: string, column: string) {
        super(`ER_NO_REFERENCED_ROW_2: ${entity}.${column} names a row that does not exist in this organization`);
        this.name = "TenantReferenceError";
    }
}

/** Throws TenantReferenceError when a foreign key of [rows] (new rows, or the changes of one) leaves [organizationId]. */
export async function assertOwnReferences(manager: EntityManager, entity: EntityTarget<any>, rows: any[], organizationId: unknown): Promise<void> {
    const metadata = manager.connection.getMetadata(entity);
    for (const relation of metadata.relations.filter(item => item.isOwning && (item.isManyToOne || item.isOneToOne))) {
        const target = relation.inverseEntityMetadata.target;
        const tenantColumn = tenantColumnOf(target);
        const [join] = relation.joinColumns;
        if (tenantColumn === null || relation.joinColumns.length !== 1 || !join.referencedColumn) continue;
        const ids = new Map<string, unknown>();
        for (const row of rows) {
            const value: unknown = join.getEntityValue(row);
            if (value !== undefined && value !== null) ids.set(String(value), value);
        }
        if (ids.size === 0) continue;
        const where: FindOptionsWhere<any> = { [join.referencedColumn.propertyName]: In([...ids.values()]), [tenantColumn]: organizationId };
        const own = await manager.count(target, { where });
        if (own !== ids.size) throw new TenantReferenceError(metadata.name, join.propertyName);
    }
}
