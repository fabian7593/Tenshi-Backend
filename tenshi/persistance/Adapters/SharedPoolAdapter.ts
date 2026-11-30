import { QueryRunner } from "typeorm";
import { IDatabaseAdapter } from "tenshi/persistance/DataBaseHelper/IDatabaseAdapter";
import { Database } from "tenshi/persistance/TypeORMConnection";

/**
 * Raw SQL and stored procedures on the pool of the single DataSource (DB.CONNECTION_LIMIT):
 * a connection is a TypeORM QueryRunner, released back to the pool after the action.
 * Parameters always travel apart from the SQL text ("CALL GetLogsWithFilters(?, ?, ?, ?, ?)").
 */
export class SharedPoolAdapter implements IDatabaseAdapter {

    async getConnection(): Promise<QueryRunner> {
        const dataSource = await Database.getInstance();
        const queryRunner = dataSource.createQueryRunner();
        await queryRunner.connect();
        return queryRunner;
    }

    releaseConnection(conn: QueryRunner): void {
        if (conn && !conn.isReleased) {
            void conn.release();
        }
    }

    async executeQuery<T>(conn: QueryRunner, query: string, params: any[] = []): Promise<T> {
        return await conn.query(query, params) as T;
    }
}
