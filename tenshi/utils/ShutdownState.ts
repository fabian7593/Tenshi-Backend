/*
    Whether this process is closing (see Shutdown in tenshi/app/App.ts): from that moment GET /ready answers
    503 and the answers ask the client to open a new connection (to another process of the cluster).
    It lives in its own file so the health routes and the app read the same value.
*/

let shuttingDown = false;

/** true from the moment the shutdown starts. */
export function isShuttingDown(): boolean {
    return shuttingDown;
}

/** Set by TenshiMain (false) and Shutdown (true). */
export function setShuttingDown(value: boolean): void {
    shuttingDown = value;
}
