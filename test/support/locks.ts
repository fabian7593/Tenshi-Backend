import type { EntityManager, QueryRunner } from 'typeorm';
import { translateSql } from '@TenshiJS/persistance/Dialect/EngineConnection';

/** Runs a statement that takes a lock and waits one second at most for it (this statement only): each engine says it in its own way. */
export async function waitOneSecond(on: EntityManager | QueryRunner, sql: string, params: unknown[]): Promise<any> {
    const engine = String(on.connection.options.type);
    if (engine === 'postgres') {
        await on.query("SET LOCAL lock_timeout = '1s'");
        return on.query(sql, params as any[]);
    }
    if (engine === 'mssql') {
        // Each statement of SQL Server forgets the settings of the one before: they go together
        const [statement] = translateSql('mssql', sql, params as any[]);
        return on.query(`SET LOCK_TIMEOUT 1000; ${statement.sql}`, statement.params);
    }
    return on.query(`SET STATEMENT innodb_lock_wait_timeout = 1 FOR ${sql}`, params as any[]);
}
