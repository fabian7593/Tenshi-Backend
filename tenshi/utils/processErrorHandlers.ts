import { maskSecretsForLog } from 'tenshi/utils/httpUtils';

/**
 * The last net under the whole process.
 *
 *  - unhandledRejection: a promise rejected without a catch belongs to one request or one task;
 *    it is written to the log and the process keeps serving the others.
 *  - uncaughtException: an exception thrown outside any request can leave the process half broken;
 *    it is written to the log and the process shuts down cleanly (the process manager starts a new one).
 *
 * Every text is masked (tokens, password hashes, "password=..." values) before it is written.
 */

export interface ProcessErrorHandlerParts {
    /** Writes one line to the process log */
    log: (message: string) => void;
    /** Closes the server and the database, then exits */
    shutdown: (reason: string) => Promise<void> | void;
    /** Where the listeners go; the real process by default (the tests pass a fake one) */
    target?: Pick<NodeJS.Process, "on">;
}

/** The error's stack (or its text) without secrets, in one string. */
export function describeProcessError(error: unknown): string {
    if (error instanceof Error) {
        return maskSecretsForLog(error.stack ?? `${error.name}: ${error.message}`);
    }
    return maskSecretsForLog(String(error));
}

/**
 * Registers both listeners once, at startup.
 */
export function registerProcessErrorHandlers(parts: ProcessErrorHandlerParts): void {
    const target = parts.target ?? process;

    target.on("unhandledRejection", (reason: unknown) => {
        parts.log(`[UNHANDLED REJECTION] the process goes on: ${describeProcessError(reason)}`);
    });

    target.on("uncaughtException", (error: Error) => {
        parts.log(`[UNCAUGHT EXCEPTION] shutting down: ${describeProcessError(error)}`);
        void parts.shutdown("uncaughtException");
    });
}
