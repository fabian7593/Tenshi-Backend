import { EntityManager, EntityTarget, FindOptionsWhere, In } from "typeorm";
import { entityNameOf, tenantColumnOf } from "tenshi/tenancy/TenantEntities";
import { moduleRegistry } from "tenshi/modules/ModuleRegistry";

/*
    A row of an organization that points to a row of another one (an appointment with the service of another company).

    The foreign key of the database only checks that the id exists, whoever it belongs to. GenericRepository calls this before
    it saves: every foreign key that points to a tenant entity must name a row of the SAME organization. The answer is the one of
    an id that does not exist (400 invalid_reference), so nobody learns which ids another organization has.

    The same goes for the rows of a person (personalEntities of defineModule): a card of a person names a deck of the same person.
*/

/** The error the engine gives for an id that does not exist: DatabaseErrorCodes.ts turns both into "invalid_reference". */
export class TenantReferenceError extends Error {
    readonly code = "ER_NO_REFERENCED_ROW_2";

    constructor(entity: string, column: string, where: string = "in this organization") {
        super(`ER_NO_REFERENCED_ROW_2: ${entity}.${column} names a row that does not exist ${where}`);
        this.name = "TenantReferenceError";
    }
}

/** Throws TenantReferenceError when a foreign key of [rows] (new rows, or the changes of one) leaves [organizationId]. */
export async function assertOwnReferences(manager: EntityManager, entity: EntityTarget<any>, rows: any[], organizationId: unknown): Promise<void> {
    await assertReferences(manager, entity, rows, tenantColumnOf, organizationId, "in this organization");
}

/** The rows of [target] belong to a person (defineModule personalEntities). */
export function isPersonalEntity(target: unknown): boolean {
    const name = entityNameOf(target);
    return moduleRegistry.personalEntities().some(entity => entity === target || entityNameOf(entity) === name);
}

/**
 * Throws TenantReferenceError when a row of a personal entity points to a row of another person. [owner] is whose the rows are when
 * they do not say it (the changes of a row carry only what changes). A row without a person (the application made it) is not checked.
 */
export async function assertPersonReferences(manager: EntityManager, entity: EntityTarget<any>, rows: any[], owner: unknown = null): Promise<void> {
    if (!isPersonalEntity(entity)) return;
    const byPerson = new Map<string, any[]>();
    for (const row of rows) {
        const person: unknown = row?.user_id ?? owner;
        if (person === null || person === undefined) continue;
        byPerson.set(String(person), [...(byPerson.get(String(person)) ?? []), row]);
    }
    for (const [person, own] of byPerson) {
        await assertReferences(manager, entity, own, target => isPersonalEntity(target) ? "user_id" : null, person, "for this person");
    }
}

/** Every foreign key of [rows] whose target has the column [columnOf] must name a row with [value] in it. */
async function assertReferences(manager: EntityManager, entity: EntityTarget<any>, rows: any[], columnOf: (target: unknown) => string | null,
                                value: unknown, where: string): Promise<void> {
    const metadata = manager.connection.getMetadata(entity);
    for (const relation of metadata.relations.filter(item => item.isOwning && (item.isManyToOne || item.isOneToOne))) {
        const target = relation.inverseEntityMetadata.target;
        const column = columnOf(target);
        const [join] = relation.joinColumns;
        if (column === null || relation.joinColumns.length !== 1 || !join.referencedColumn) continue;
        const ids = new Map<string, unknown>();
        for (const row of rows) {
            const id: unknown = join.getEntityValue(row);
            if (id !== undefined && id !== null) ids.set(String(id), id);
        }
        if (ids.size === 0) continue;
        const own: FindOptionsWhere<any> = { [join.referencedColumn.propertyName]: In([...ids.values()]), [column]: value };
        if (await manager.count(target, { where: own }) !== ids.size) throw new TenantReferenceError(metadata.name, join.propertyName, where);
    }
}
