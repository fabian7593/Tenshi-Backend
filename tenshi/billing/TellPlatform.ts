import { runAfterCommit } from "tenshi/persistance/TransactionScope";
import { insertLogBackend } from "tenshi/utils/logsUtils";

/**
 * An error log for the platform: money came in and a person has to look at it (ADR 0033). After the commit of the transaction in course, so one
 * that is tried again tells it once, and one that rolls back tells nothing.
 */
export function tellPlatform(method: string, className: string, message: string): void {
    const log = () => insertLogBackend(method, className, message, 500, "ERROR", null, null).catch(() => undefined);
    if (!runAfterCommit(log)) void log();
}
