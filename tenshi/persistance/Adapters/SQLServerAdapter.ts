/*
    Database adapter for SQL Server (experimental; a connection pool behind IDatabaseAdapter).
*/
import { IDatabaseAdapter } from 'tenshi/persistance/DataBaseHelper/IDatabaseAdapter';
import sql, { ConnectionPool, Request } from 'mssql';

import ConfigManager  from "tenshi/config/ConfigManager";
const config = ConfigManager.getInstance().getConfig();

/** EXPERIMENTAL (not tested in CI): SQL Server is not an officially supported engine of Tenshi 2.0. */
export class SqlServerAdapter implements IDatabaseAdapter {

    private pool: ConnectionPool;
    private static instance: SqlServerAdapter;

    constructor() {
        //SQL Server Config (the pool honours DB.CONNECTION_LIMIT)
        this.pool = new sql.ConnectionPool({
            server: config.DB.HOST,
            user: config.DB.USER,
            password: config.DB.PASSWORD,
            database: config.DB.NAME,
            port: config.DB.PORT,
            pool: { max: Math.max(1, Number(config.DB.CONNECTION_LIMIT) || 10), min: 0 }
        });
    }

    public static getInstance(): SqlServerAdapter {
        if (!SqlServerAdapter.instance) {
            SqlServerAdapter.instance = new SqlServerAdapter();
        }
        return SqlServerAdapter.instance;
    }

    async getConnection(): Promise<ConnectionPool> {
        return await this.pool.connect();
    }

    releaseConnection(conn: ConnectionPool): void {
        conn.close();  // SQL Server use close instead of release
    }

    async executeQuery<T>(conn: ConnectionPool, query: string, params: any[] = []): Promise<T> {
        const request = new Request(conn);
        params.forEach((param, index) => {
            request.input(`param${index}`, param);
        });
        const result = await request.query(query);
        return result.recordset as unknown as T;
    }
}
