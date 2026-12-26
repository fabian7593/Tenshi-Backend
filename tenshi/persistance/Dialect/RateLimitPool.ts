/*
    The store of rate-limiter-flexible for MySQL asks for a pool of mysql2 (getConnection, query with a callback). This gives it one on top
    of the single DataSource, so its counters live in tenshi_rate_limits with PostgreSQL and SQL Server too: its SQL is translated as
    any other.
*/
import type { DataSource, QueryRunner } from "typeorm";

type Callback = (error: any, rows?: any) => void;

class RateLimitConnection {
    constructor(private readonly runner: QueryRunner, private readonly table: string) {}

    query(sql: string, params: any[] | Callback, callback?: Callback): void {
        const done = (typeof params === "function" ? params : callback) as Callback;
        this.run(sql, typeof params === "function" ? [] : params).then(rows => done(null, rows), error => done(error));
    }

    private async run(sql: string, params: any[]): Promise<any> {
        if (sql === "BEGIN") return this.runner.startTransaction();
        if (sql === "COMMIT") return this.runner.commitTransaction();
        // ??.?? is the database and the table, that travel as the two first values
        const text = sql.replace(/\?\?\.\?\?( VALUES)?/, (_, values) => `\`${this.table}\`${values ? " (`key`, points, expire) VALUES" : ""}`).replace(/;\s*$/, "");
        return this.runner.query(text, params.slice(2));
    }

    rollback(): void {
        if (this.runner.isTransactionActive) void this.runner.rollbackTransaction().catch(() => undefined);
    }

    release(): void {
        void this.runner.release().catch(() => undefined);
    }
}

/** A pool like the one of mysql2, for the table of the counters. */
export function rateLimitPool(dataSource: DataSource, table: string): { getConnection(callback: (error: any, connection?: RateLimitConnection) => void): void } {
    return {
        getConnection(callback): void {
            const runner = dataSource.createQueryRunner();
            runner.connect().then(() => callback(null, new RateLimitConnection(runner, table)), error => {
                void runner.release().catch(() => undefined);
                callback(error);
            });
        }
    };
}
