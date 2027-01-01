import { EntityManager } from "typeorm";
import { assertNotProbing } from "tenshi/openapi/RouteProbe";
import { IsolationLevel } from "typeorm/driver/types/IsolationLevel";
import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import {
    TransactionScope, currentTransaction, outsideTransaction, runInTransactionScope,
} from "tenshi/persistance/TransactionScope";

/*
    Several writes that must happen together or not at all ("rollback of several executions").

        await withTransaction(async (manager) => {
            const user = await userRepository.add(newUser);                 // joins the transaction
            await identityRepository.withManager(manager).add({ ... });     // the same, said explicitly
        });

    - Everything done with [manager], with a repository bound to it (withManager), or with ANY
      GenericRepository while the work runs (the transaction "in course", see TransactionScope.ts) is
      one database transaction: when the function ends it is committed; when it throws, every write
      is rolled back and the same error is thrown again to the caller.
    - Raw SQL through another connection (the stored procedures of the adapters) and the logs
      (insertLog writes them outside on purpose, when the transaction ended) are not part of it.
    - Nested calls (a withTransaction inside another one) open a SAVEPOINT: when the inner work
      throws, only its writes are undone and the error goes up; the outer work may catch it and go on.
    - A deadlock or a lock wait timeout tries the WHOLE transaction again (DB.TRANSACTION_RETRIES
      times, 2 by default, with a short pause): the work must be safe to run again (no emails or HTTP
      calls inside). Only the outermost transaction tries again.
    - Events published inside (EventBus.publish) wait for the commit, and are dropped on rollback.
    - Keep transactions short: no emails, HTTP calls or file uploads inside (they cannot be rolled
      back, and they hold the database locks while they wait). Do them after the commit.
*/

export interface TransactionOptions {
    /** A manager of a transaction in course: the work runs inside it, in a savepoint */
    manager?: EntityManager | null;
    /** Times the whole transaction is tried again after a deadlock or a lock timeout (default DB.TRANSACTION_RETRIES) */
    retries?: number;
    /** Isolation level of a new transaction (default: the one of the database) */
    isolation?: IsolationLevel;
}

/** Thrown when a transaction keeps failing by deadlocks or lock timeouts after every retry. */
export class TransactionConflictError extends Error {
    constructor(message: string = "The transaction was stopped by a deadlock or a lock wait timeout") {
        super(message);
        this.name = "TransactionConflictError";
    }
}

/** The scopes of the open transactions, by their manager (a nested call finds its parent). */
const openScopes = new WeakMap<EntityManager, TransactionScope>();

/** Whether [manager] belongs to a transaction that is still open. */
export function isInTransaction(manager: EntityManager | null | undefined): boolean {
    return manager?.queryRunner?.isTransactionActive === true;
}

/**
 * Whether [error] is a deadlock or a lock wait timeout (the cases where trying the transaction again
 * usually works): MySQL/MariaDB 1213, 1205 and 1020, PostgreSQL 40P01, 40001 and 55P03, SQL Server 1205.
 * 1020 is "Record has changed since last read" (MariaDB with innodb_snapshot_isolation on): a row that was read, or that is
 * to be locked, was changed by another transaction after the snapshot of this one; a new try takes a new snapshot.
 */
export function isLockConflict(error: any): boolean {
    if (!error) return false;
    if (error instanceof TransactionConflictError) return true;
    const code = String(error.code ?? error.driverError?.code ?? "");
    const errno = Number(error.errno ?? error.driverError?.errno ?? error.number ?? error.driverError?.number);
    return code === "ER_LOCK_DEADLOCK" || code === "ER_LOCK_WAIT_TIMEOUT" ||
           code === "40P01" || code === "40001" || code === "55P03" ||
           errno === 1213 || errno === 1205 || errno === 1020;
}

/** How many times a transaction is tried again, and the pause between tries (DB.TRANSACTION_*). */
function retrySettings(options: TransactionOptions): { retries: number; delayMs: number } {
    const db: any = ConfigManager.getInstance().getConfig().DB ?? {};
    const retries = options.retries ?? db.TRANSACTION_RETRIES ?? 2;
    const delayMs = Number(db.TRANSACTION_RETRY_DELAY_MS ?? 50);
    return {
        retries: Math.max(0, Math.min(10, Math.floor(Number(retries) || 0))),
        delayMs: Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 50,
    };
}

function pause(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Watches the queries of the transaction: a deadlock or a lock timeout marks the scope, and from
 * then on only the rollback statements run (after a deadlock the server already undid the
 * transaction: a later statement would run outside of it and be saved on its own).
 */
function watchLockConflicts(manager: EntityManager, scope: TransactionScope): void {
    const runner: any = manager.queryRunner;
    if (!runner || runner.__tenshiWatched) return;
    const original = runner.query.bind(runner);
    runner.query = async (query: string, ...rest: any[]) => {
        const isRollback = /^\s*ROLLBACK/i.test(String(query));
        if (scope.lockConflict && !isRollback) {
            throw new TransactionConflictError();
        }
        try {
            return await original(query, ...rest);
        } catch (error) {
            if (isLockConflict(error)) {
                scope.lockConflict = true;
            }
            // The savepoint may not exist any more after a deadlock: the outer rollback cleans up
            if (scope.lockConflict && /^\s*ROLLBACK\s+TO\s+SAVEPOINT/i.test(String(query))) {
                return undefined;
            }
            throw error;
        }
    };
    runner.__tenshiWatched = true;
}

/** Runs the tasks kept for after the commit or the end (outside any transaction). Their errors never stop the others. */
async function runKeptTasks(tasks: Array<() => unknown>): Promise<void> {
    for (const task of tasks) {
        try {
            await outsideTransaction(() => task());
        } catch {
            // A task (an event) reports its own errors (see EventBus.runSafely)
        }
    }
}

/** A withTransaction inside another one: a SAVEPOINT of the outer transaction. */
async function runInSavepoint<T>(outer: EntityManager, work: (manager: EntityManager) => Promise<T>): Promise<T> {
    const scope = openScopes.get(outer) ?? { manager: outer, afterCommit: [], lockConflict: false };
    if (!openScopes.has(outer)) {
        openScopes.set(outer, scope);
        watchLockConflicts(outer, scope);
    }
    const runner = outer.queryRunner!;
    const keptBefore = scope.afterCommit.length;
    // TypeORM opens a SAVEPOINT when its query runner is already inside a transaction
    await runner.startTransaction();
    try {
        const result = await runInTransactionScope(scope, () => work(outer));
        if (scope.lockConflict) {
            throw new TransactionConflictError();
        }
        await runner.commitTransaction();
        return result;
    } catch (error) {
        // Undo only the writes of this savepoint, and forget the events published in it
        await runner.rollbackTransaction().catch(() => undefined);
        scope.afterCommit.length = keptBefore;
        throw error;
    }
}

/**
 * Runs [work] inside one database transaction and returns what it returns.
 * Throws (after the rollback) whatever [work] throws.
 */
export async function withTransaction<T>(work: (manager: EntityManager) => Promise<T>,
                                         options: TransactionOptions = {}): Promise<T> {
    assertNotProbing("A transaction");
    if (typeof work !== "function") {
        throw new Error("withTransaction needs a function: withTransaction(async (manager) => { ... })");
    }

    // Already inside a transaction (passed by hand, or the one in course): a savepoint of it
    const ambient = currentTransaction();
    const outer = isInTransaction(options.manager) ? options.manager!
        : (ambient !== null && isInTransaction(ambient.manager) ? ambient.manager : null);
    if (outer !== null) {
        return runInSavepoint(outer, work);
    }

    const dataSource = await Database.getInstance();
    const { retries, delayMs } = retrySettings(options);
    for (let attempt = 0; ; attempt++) {
        const scope: TransactionScope = { manager: dataSource.manager, afterCommit: [], afterEnd: [], lockConflict: false };
        try {
            const run = async (manager: EntityManager) => {
                scope.manager = manager;
                openScopes.set(manager, scope);
                watchLockConflicts(manager, scope);
                const result = await runInTransactionScope(scope, () => work(manager));
                if (scope.lockConflict) {
                    // The work caught the error and went on: its writes cannot be trusted, try it again
                    throw new TransactionConflictError();
                }
                return result;
            };
            const result = await (options.isolation
                ? dataSource.transaction(options.isolation, run)
                : dataSource.transaction(run)).finally(() => runKeptTasks(scope.afterEnd ?? []));
            await runKeptTasks(scope.afterCommit);
            return result;
        } catch (error) {
            const conflict = isLockConflict(error) || scope.lockConflict;
            if (conflict && attempt < retries) {
                // A short pause that grows, with some randomness so two clients do not collide again
                await pause(delayMs * (attempt + 1) + Math.floor(Math.random() * (delayMs + 1)));
                continue;
            }
            if (conflict && !(error instanceof TransactionConflictError) && !isLockConflict(error)) {
                // The work turned the conflict into another error (an answer): say what really happened
                throw new TransactionConflictError();
            }
            throw error;
        }
    }
}
