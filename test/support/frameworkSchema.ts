import fs from 'fs';
import path from 'path';
import { DataSource } from 'typeorm';
import { schemaDiff } from '@TenshiJS/persistance/Setup';

const ENTITIES = path.resolve(__dirname, '../../src/entity');

/** The tables of the entities of the project (src/entity). */
function projectTables(dataSource: DataSource): string[] {
    const files = fs.existsSync(ENTITIES) ? fs.readdirSync(ENTITIES, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts')) : [];
    const classes = new Set(files.flatMap(file =>
        [...fs.readFileSync(path.join(ENTITIES, file), 'utf8').matchAll(/^export (?:default )?(?:abstract )?class (\w+)/gm)].map(match => match[1])));
    return dataSource.entityMetadatas.filter(entity => classes.has(entity.name)).map(entity => entity.tableName);
}

/**
 * What would have to change for the tables of Tenshi to be exactly its entities: nothing, or a migration is missing. A table of the project
 * is not looked at here, because these tests are the ones of a module of Tenshi: integration/Migrations.test.ts checks the whole schema.
 */
export async function frameworkDiff(dataSource: DataSource): Promise<string[]> {
    const tables = projectTables(dataSource).map(table => new RegExp(`\\b${table}\\b`));
    return (await schemaDiff(dataSource)).up.filter(sql => !tables.some(table => table.test(sql)));
}
