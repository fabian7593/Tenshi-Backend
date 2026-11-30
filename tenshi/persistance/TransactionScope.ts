import { AsyncLocalStorage } from "async_hooks";
import type { EntityManager } from "typeorm";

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
    /** true once a query failed by a deadlock or a lock wait timeout: the transaction must be tried again */
    lockConflict: boolean;
}

const storage = new AsyncLocalStorage<TransactionScope | null>();

/** The transaction the running code is inside of, or null. */
export function currentTransaction(): TransactionScope | null {
    return storage.getStore() ?? null;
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
