import type { EntityMetadata, EntityTarget, FindOptionsOrder } from "typeorm";
import type { PrivacyHandler } from "tenshi/privacy/PrivacyRegistry";

/*
    The rows of the entities a module declares in personalEntities belong to a person (their user_id), so they are part of its
    personal data: the module does not have to write a privacy handler for them.
*/

/** By the primary key of the table, which is not always a column id: it may be the person (user_id), or several columns. */
function byPrimaryKey(metadata: EntityMetadata): FindOptionsOrder<any> {
    return Object.fromEntries(metadata.primaryColumns.map(column => [column.propertyPath, "ASC"]));
}

/** The handler of the personal entities of a module: the export has a list per table, and the erasure starts with the last entity (the children). */
export function personalPrivacyHandler(moduleName: string, entities: Array<EntityTarget<any>>): PrivacyHandler {
    return {
        name: moduleName,

        async export({ userId, manager }) {
            const sections: Record<string, unknown[]> = {};
            for (const entity of entities) {
                const metadata = manager.connection.getMetadata(entity);
                sections[metadata.tableName] = await manager.find(entity, { where: { user_id: userId }, order: byPrimaryKey(metadata) });
            }
            return sections;
        },

        async erase({ userId, manager }) {
            for (const entity of [...entities].reverse()) {
                await manager.delete(entity, { user_id: userId });
            }
        },
    };
}
