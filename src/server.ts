//*************************************** */
//    Entry point: node build/src/server.js
//*************************************** */
// The aliases first: every import below uses them
import '../tenshi/aliases';

import { registerProcessErrorHandlers } from '@TenshiJS/utils/processErrorHandlers';
import { maskSecretsForLog } from '@TenshiJS/utils/httpUtils';
import { gracefulShutdown, onShutdownRequest, signalReady } from '@TenshiJS/utils/GracefulShutdown';

type AppModule = typeof import('@TenshiJS/app/App');
let appModule: AppModule | null = null;

/** Writes a line to the console and, when the configuration is loaded, to the log file. */
function logError(message: string): void {
  console.error(message);
  try {
    // Loaded lazily: the logger needs the configuration
    require('@TenshiJS/utils/logger').default('ERROR', message);
  } catch {
    // The configuration could not be read: the console line is all we have
  }
}

/** SERVER.SHUTDOWN_TIMEOUT_MS when the configuration is loaded (15 s otherwise), plus the database close. */
function shutdownDeadlineMs(): number {
  try {
    const config = require('@TenshiJS/config/ConfigManager').default.getInstance().getConfig();
    return (Number(config.SERVER.SHUTDOWN_TIMEOUT_MS) || 15_000) + 2_000;
  } catch {
    return 17_000;
  }
}

/**
 * Shuts down once (a second signal does not start it again): /ready answers 503, the requests in
 * course end, the jobs stop, the database pool closes. Exits anyway at the deadline.
 */
const shutdown = gracefulShutdown({
  stopJobs: () => undefined, // Shutdown() stops them, after /ready starts answering 503
  closeServer: async () => { if (appModule) await appModule.Shutdown(); },
  closeDatabase: () => undefined, // Shutdown() closes it after the last request
  exit: (code) => process.exit(code),
  log: (message) => console.log(maskSecretsForLog(message)),
  deadlineMs: shutdownDeadlineMs(),
});

registerProcessErrorHandlers({
  log: logError,
  shutdown: (reason) => shutdown(reason, 1),
});

// SIGTERM (Docker, systemd), SIGINT (Ctrl+C, PM2) and PM2's "shutdown" message (Windows)
onShutdownRequest((reason) => void shutdown(reason));


//*************************************** */
//              START SERVER
//*************************************** */
(async () => {
  try {
    // Loading the app reads the configuration: a missing or unsafe one ends here with a clear message
    appModule = await import('@TenshiJS/app/App');
    await appModule.TenshiMain();
    // PM2 (wait_ready) sends requests to this process only from now on
    signalReady();
  } catch (error: any) {
    // Only the message: never the configuration or the stack of a database error with its parameters
    console.error(`Tenshi could not start: ${maskSecretsForLog(String(error?.message ?? error))}`);
    process.exit(1);
  }
})();
