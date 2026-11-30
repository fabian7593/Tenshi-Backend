/*
    Graceful shutdown and "ready" signal (PM2 cluster mode, Docker, systemd).

    A reload in PM2 cluster mode starts the new process, waits for its "ready" message (sent when it
    already listens), sends the new connections to it and only then asks the old process to end
    (SIGINT; on Windows a "shutdown" message). The old process ends without cutting anyone:

     1. it stops scheduling jobs;
     2. it stops accepting connections (GET /ready answers 503 meanwhile) and finishes the requests
        in course; idle keep-alive connections are closed at once;
     3. it waits for the jobs that were already running;
     4. it closes the database pool and exits.

    If something hangs it exits anyway at the deadline (SERVER.SHUTDOWN_TIMEOUT_MS, below the
    kill_timeout of ecosystem.config.js).
*/

export interface ShutdownParts {
    /** Stops the scheduled jobs of this process and waits for the runs in course */
    stopJobs: () => Promise<void> | void;
    /** Stops accepting connections and resolves when the ones in course end */
    closeServer: () => Promise<void>;
    closeDatabase: () => Promise<void> | void;
    exit: (code: number) => void;
    log: (message: string) => void;
    /** The most the whole shutdown takes; then it exits anyway. Default 15 s */
    deadlineMs?: number;
}

/**
 * The shutdown of this process, once: a second signal (SIGINT and then SIGTERM) does not start it
 * again. Returns the function the signal handlers call.
 */
export function gracefulShutdown(parts: ShutdownParts): (reason: string, exitCode?: number) => Promise<void> {
    let started = false;
    const deadlineMs = parts.deadlineMs ?? 15_000;

    return async (reason: string, exitCode: number = 0) => {
        if (started) return;
        started = true;
        parts.log(`Closing Tenshi (${reason}): finishing the requests in course...`);
        const deadline = setTimeout(() => {
            parts.log(`Shutdown (${reason}): ${deadlineMs} ms passed, exiting anyway`);
            parts.exit(1);
        }, deadlineMs);
        deadline.unref?.();

        try {
            await parts.stopJobs();
            await parts.closeServer();
            await parts.closeDatabase();
            clearTimeout(deadline);
            parts.log("Server Close Successfull.");
            parts.exit(exitCode);
        } catch (error: any) {
            clearTimeout(deadline);
            parts.log(`Shutdown error (${reason}): ${String(error?.message ?? error)}`);
            parts.exit(1);
        }
    };
}

/**
 * "I am listening": PM2 (wait_ready: true) waits for this message before it sends requests to the
 * new process. Without PM2 (no IPC channel) it does nothing and returns false.
 */
export function signalReady(send: ((message: string) => unknown) | null | undefined = process.send?.bind(process)): boolean {
    if (typeof send !== "function") return false;
    send("ready");
    return true;
}

/**
 * Listens for the ways a process is asked to end: SIGTERM, SIGINT and PM2's "shutdown" message
 * (Windows has no signals between processes). Returns a function that removes the listeners.
 */
export function onShutdownRequest(handler: (reason: string) => void, target: NodeJS.Process = process): () => void {
    const onTerm = () => handler("SIGTERM");
    const onInt = () => handler("SIGINT");
    const onMessage = (message: unknown) => {
        if (message === "shutdown") handler("shutdown message");
    };
    target.on("SIGTERM", onTerm);
    target.on("SIGINT", onInt);
    target.on("message", onMessage);
    return () => {
        target.off("SIGTERM", onTerm);
        target.off("SIGINT", onInt);
        target.off("message", onMessage);
    };
}
