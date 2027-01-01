import { AsyncLocalStorage, AsyncResource } from "async_hooks";
import type { DataSource, EntityManager } from "typeorm";

/*
    The transaction "in course" of the code that is running now (an ambient transaction).

    withTransaction (Transaction.ts) keeps the manager of its transaction here while its work runs,
    also across awaits (AsyncLocalStorage follows the async calls). This lets the code below join it
    without receiving the manager by hand:

      - GenericRepository uses this manager for its generic methods (add, update, findById...);
      - a nested withTransaction opens a SAVEPOINT on it instead of a new transaction;
      - the EventBus keeps the events published inside and publishes them after the commit (they are
        dropped when the transaction rolls back: nobody hears about a change that never happened).

    This file has no database imports on purpose: the EventBus loads it, and the EventBus must load
    before the database layer.
*/

/** The state of one open transaction. */
export interface TransactionScope {
    /** The manager of the transaction (all its queries go through one connection) */
    manager: EntityManager;
    /** Work to run after the outermost commit (the events published inside); dropped on rollback */
    afterCommit: Array<() => unknown>;
    /** Work to run when the outermost transaction ended, saved or undone, with its connection back in the pool (the logs) */
    afterEnd?: Array<() => unknown>;
    /** true once a query failed by a deadlock or a lock wait timeout: the transaction must be tried again */
    lockConflict: boolean;
}

const storage = new AsyncLocalStorage<TransactionScope | null>();

/** The transaction the running code is inside of, or null. */
export function currentTransaction(): TransactionScope | null {
    return storage.getStore() ?? null;
}

/**
 * Where the SQL of code that may run inside a transaction goes: the connection of the transaction in course, else [dataSource]. A
 * transaction that asks the pool for a second connection may stop the process: when every connection (DB.CONNECTION_LIMIT) is in a
 * transaction that waits for one more, none of them ends.
 */
export function readerInCourse(dataSource: DataSource): Pick<DataSource, "query"> {
    return openManager(dataSource) ?? dataSource;
}

/** The same for the code that needs an EntityManager (find, save...). */
export function managerInCourse(dataSource: DataSource): EntityManager {
    return openManager(dataSource) ?? dataSource.manager;
}

function openManager(dataSource: DataSource): EntityManager | null {
    const manager = currentTransaction()?.manager;
    return manager?.connection === dataSource && manager.queryRunner?.isTransactionActive === true ? manager : null;
}

/** Runs [work] with [scope] as the transaction in course (Transaction.ts calls it). */
export function runInTransactionScope<T>(scope: TransactionScope, work: () => T): T {
    return storage.run(scope, work);
}

/**
 * Runs [work] OUTSIDE any transaction in course: its writes are not rolled back with it. Used for
 * the rows that must stay even when the transaction fails (the logs of an error).
 */
export function outsideTransaction<T>(work: () => T): T {
    return storage.run(null, work);
}

/**
 * Inside a transaction: keeps [task] to run after the commit and returns true. Outside of one it
 * does nothing and returns false (the caller runs the task now).
 */
export function runAfterCommit(task: () => unknown): boolean {
    const scope = currentTransaction();
    if (scope === null) {
        return false;
    }
    scope.afterCommit.push(task);
    return true;
}

/**
 * Inside a transaction: keeps [task] to run outside of it when it ended, also when it was undone, and returns true. For what must
 * stay and needs a connection of its own (the logs): waiting for a second connection inside is what stops a process, see
 * readerInCourse(). false: nobody would run it (no transaction, or not one of withTransaction), the caller runs it now.
 */
export function runAfterEnd(task: () => unknown): boolean {
    const scope = currentTransaction();
    if (!scope?.afterEnd || scope.manager.queryRunner?.isTransactionActive !== true) return false;
    // With the organization and the request of the code that asked for it
    scope.afterEnd.push(AsyncResource.bind(() => outsideTransaction(task)));
    return true;
}
