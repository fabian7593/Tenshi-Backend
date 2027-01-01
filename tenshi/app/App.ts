/*
    The Express application of Tenshi: builds the middleware chain, mounts the routes of the enabled modules,
    starts the database and the jobs, and shuts everything down in order.
*/
//*************************************** */
//      The Express application of Tenshi
//*************************************** */
import http from 'http';
import net from 'net';
import express, { Express, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import { EntitySchema } from 'typeorm';

import ConfigManager, { removedConfigKeysIn } from '@TenshiJS/config/ConfigManager';
import { assertSafeProductionConfig, productionConfigWarnings } from '@TenshiJS/config/StartupGuard';
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { ConstGeneral } from '@TenshiJS/consts/Const';
import { debuggingMessage } from '@TenshiJS/utils/logsUtils';
import { startJobs, stopJobs } from '@TenshiJS/jobs/JobScheduler';
import { warnIfRagFulltextDamaged } from '@TenshiJS/ai/rag/RagMaintenance';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { aiConfigurationWarnings } from '@TenshiJS/ai/AI';
import { embeddingsWarnings } from '@TenshiJS/embeddings/EmbeddingsSettings';
import { eventBus } from '@TenshiJS/events/EventBus';
import { startQueueWorker, stopQueueWorker } from '@TenshiJS/queue/JobWorker';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { mountModuleRoutes, toRouter } from '@TenshiJS/modules/ModuleRoutes';
import { RouterSource } from '@TenshiJS/modules/defineModule';
import { isShuttingDown, setShuttingDown } from '@TenshiJS/utils/ShutdownState';
import { fixTenancyModeAtStart } from '@TenshiJS/tenancy/Tenancy';
import { closeCache, startCache } from '@TenshiJS/cache/CacheFactory';
import { APPLICATION_TAG, routeRegistry } from '@TenshiJS/openapi/RouteRegistry';

//*************************************** */
//          Modules and entities
//*************************************** */
// The composition of the application (src/appModules.ts) registers its modules: see loadAppModules below
import { loadAppModules } from '@TenshiJS/app/Composition';
import { DEFAULT_ENTITIES, applicationEntities } from '@TenshiJS/app/Entities';
export { HEALTH_PATH, READY_PATH } from '@TenshiJS/builtin/health/routers/HealthRoutes';

//*************************************** */
//          Middlewares
//*************************************** */
import StartMiddleware from '@TenshiJS/middlewares/StartMiddleware';
import RateLimitMiddleware from '@TenshiJS/middlewares/RateLimitMiddleware';
import RouteNotFoundMiddleware from '@TenshiJS/middlewares/RouteNotFoundMiddleware';
import { CorsHandlerMiddleware } from '@TenshiJS/middlewares/CorsHandlerMiddleware';
import LoggingHandlerMiddleware from '@TenshiJS/middlewares/LoggingHandlerMiddleware';
import { MaintenanceMiddleware } from '@TenshiJS/middlewares/MaintenanceMiddleware';
import ErrorHandlerMiddleware from '@TenshiJS/middlewares/ErrorHandlerMiddleware';
import RequestIdMiddleware from '@TenshiJS/middlewares/RequestIdMiddleware';
import { httpCacheRules } from '@TenshiJS/middlewares/HttpCacheMiddleware';
import { rememberApplication } from '@TenshiJS/ai/agents/AppTools';

// Registers the modules of the application (safe to call more than once)
loadAppModules();

export { DEFAULT_ENTITIES, isShuttingDown };

export interface TenshiAppOptions {
    /** Extra TypeORM entities of the application (better: declare them in a module, src/appModules.ts) */
    entities?: Array<Function | string | EntitySchema>;
    /** Extra routers, mounted after the modules (better: declare them in a module) */
    routes?: RouterSource[];
    /** Mount the routes of the modules (auth, user, udc, ...). Default true. /health and /ready are always mounted */
    includeDefaultRoutes?: boolean;
    /** How often TenshiMain checks the configuration file for changes (default 2000 ms) */
    hotReloadIntervalMs?: number;
}

/** SERVER.TRUST_PROXY on the Express app (at start, and again after a configuration change). */
function applyTrustProxy(app: Express): void {
    const trustProxy = ConfigManager.getInstance().getConfig().SERVER.TRUST_PROXY;
    app.set('trust proxy', trustProxy === undefined ? false : trustProxy);
}

/**
 * Warnings at startup for the optional integrations and the modules (key names only, never values):
 *  - email: creating the email service picks the transporter of EMAIL.PROVIDER; a provider without
 *    its settings becomes the "log" transporter and prints what is missing (nothing is sent);
 *  - AI (module ai): profiles with an unknown provider, an empty key or no model;
 *  - embeddings (module embeddings): the provider "ai" sends every text to the AI provider and spends tokens;
 *  - modules: names in MODULES that are not modules, keys of the configuration that 2.0 removed (see REMOVED_CONFIG_KEYS).
 */
function warnAboutOptionalIntegrations(): void {
    const configManager = ConfigManager.getInstance();
    const config = configManager.getConfig();
    EmailService.getInstance();
    if (moduleRegistry.isActive('ai')) {
        for (const warning of aiConfigurationWarnings()) {
            console.warn(`AI is not fully configured: ${warning}.`);
        }
    }
    // The provider "ai" of the embeddings sends the texts out and spends tokens
    if (moduleRegistry.isActive('embeddings')) {
        for (const warning of embeddingsWarnings(config)) {
            console.warn(`Embeddings: ${warning}.`);
        }
    }
    // Production choices that do not stop the start (test keys allowed on purpose...)
    for (const warning of productionConfigWarnings(config)) {
        console.warn(`Production warning: ${warning}.`);
    }
    for (const warning of moduleRegistry.warnings(config)) {
        console.warn(`Modules: ${warning}.`);
    }
    for (const { key, replacement } of removedConfigKeysIn(readConfigFileQuietly(configManager.getConfigPath()))) {
        console.warn(`Configuration: ${key} was removed in 2.0 and is ignored: use ${replacement} (see UPGRADING).`);
    }
}

/** The configuration file as written (for the warning about the removed keys); {} when it cannot be read. */
function readConfigFileQuietly(file: string): any {
    try {
        return JSON.parse(require('fs').readFileSync(file, 'utf8'));
    } catch {
        return {};
    }
}

/**
 * Builds the Express application: checks the configuration (production guard, rules of the modules),
 * connects the database, and mounts the middlewares and the routes of the modules. It does not
 * listen (see TenshiMain).
 */
export async function createApp(options: TenshiAppOptions = {}): Promise<Express> {
    const configManager = ConfigManager.getInstance();
    const config = configManager.getConfig();

    // In production, refuse to start with empty or development secrets
    assertSafeProductionConfig(config, configManager.getConfigPath());
    // A module that needs another one that is off: the start says what to change
    moduleRegistry.assertConfiguration(config);
    // Single or multi-tenant, kept by this process until it stops (TENANCY.MODE is a restart key)
    fixTenancyModeAtStart(config);
    // The cache driver (memory, or Redis when CACHE.DRIVER says so: without its package or its server the start stops here)
    await startCache();

    const dataSource = await Database.getInstance([...applicationEntities(config), ...(options.entities ?? [])]);

    // Optional integrations without settings never stop the start: they say what is missing
    warnAboutOptionalIntegrations();

    // What the modules do when something happens elsewhere: subscribers of the events, handlers of
    // the queue, privacy handlers (safe to call more than once: they all have fixed names)
    moduleRegistry.registerReactions();
    // Every module said what it has: the rows of what they declared (the texts of their notices), only the missing ones
    await Database.seedDeclared(dataSource, config);

    const app = express();
    app.disable('x-powered-by');
    // 3.1.22: the tools of the app of the agents run their routes in this app (as the person of the run)
    rememberApplication(app);
    // An ETag is something a route asks for (httpCache / CACHE.HTTP.RULES), not an implicit header of every answer
    app.set('etag', false);

    // Every request gets an id (X-Request-Id): the audit and the logs of one request share it
    app.use(RequestIdMiddleware);

    // Behind a reverse proxy, req.ip must be the client and not the proxy (rate limit, logs).
    // Applied again when the configuration changes (hot reload)
    applyTrustProxy(app);
    eventBus.on('config.changed', () => applyTrustProxy(app), { name: 'app:trust-proxy' });

    // While closing, every answer asks the client to open a new connection (to another process)
    app.use((req: Request, res: Response, next: NextFunction) => {
        if (isShuttingDown()) {
            res.setHeader('Connection', 'close');
        }
        next();
    });

    //Cors handler middleware (whitelist SERVER.CORS.ALLOWED_ORIGINS)
    app.use(CorsHandlerMiddleware);

    //Liveness and readiness (module health), before maintenance, rate limit and authentication
    mountModuleRoutes(app, true);

    app.use(MaintenanceMiddleware);
    // The webhooks of the payment providers are signed over the exact bytes they sent: that route
    // keeps the raw body (a Buffer in req.body); express.json below skips a body already read
    app.use('/payments/webhooks', express.raw({ type: () => true, limit: '1mb' }));
    // The same for the webhooks of the email provider (Svix signs the exact bytes)
    app.use('/email/webhooks', express.raw({ type: () => true, limit: '1mb' }));
    app.use(express.json({ limit: '1mb' }));
    // Express 5 leaves req.body undefined when the request has no body; the routes read it as an
    // object (as with Express 4), so it starts empty
    app.use((req: Request, _res: Response, next: NextFunction) => {
        if (req.body === undefined) req.body = {};
        next();
    });


    //*************************************** */
    //              MIDDLEWARES
    //*************************************** */
    //MiddleWare to set content type to json
    app.use((req : Request, res : Response, next : NextFunction) => {
      res.setHeader(ConstGeneral.HEADER_TYPE, ConstGeneral.HEADER_JSON);
      next();
    });

    //security helmet headers middleware (independent of IS_DEBUGGING); SERVER.ENABLE_HELMET is read
    //on every request, so it can change without a restart
    const helmetHeaders = helmet();
    app.use((req: Request, res: Response, next: NextFunction) =>
      config.SERVER.ENABLE_HELMET !== false ? helmetHeaders(req, res, next) : next());

    //rate limit for dos attack middleware (SERVER.RATE_LIMIT, independent of IS_DEBUGGING)
    app.use(RateLimitMiddleware);

    //middleware to validate JWT and secret key
    app.use(StartMiddleware);
    //logging handler
    app.use(LoggingHandlerMiddleware);
    //ETag and Cache-Control of the routes named in CACHE.HTTP.RULES (none by default)
    app.use(httpCacheRules());


    //*************************************** */
    //              ROUTES
    //*************************************** */
    // The routes of the modules (src/appModules.ts). Each one is mounted when its module is loaded
    // and answers 404 with a message while its module is off (MODULES, read on every request)
    if (options.includeDefaultRoutes !== false) {
        mountModuleRoutes(app, false);
    }

    for (const source of options.routes ?? []) {
        app.use(toRouter(source));
    }
    // Routers that belong to no module are documented under their own tag
    if ((options.routes ?? []).length > 0) {
        routeRegistry.claim(APPLICATION_TAG, options.routes ?? []);
    }

    //*************************************** */
    //       NOT FOUND ROUTE MIDDLEWARE
    //*************************************** */
    app.use(RouteNotFoundMiddleware);

    //Errors passed to next(error), invalid JSON bodies...: generic answer, details only in the log
    app.use(ErrorHandlerMiddleware);

    return app;
}


//*************************************** */
//           Started Variables
//*************************************** */
let httpServer: http.Server | null = null;

/** The HTTP server started by TenshiMain (null before). */
export function getHttpServer(): http.Server | null {
    return httpServer;
}


//*************************************** */
//           Started FUNCTION
//*************************************** */
export const TenshiMain = async(options: TenshiAppOptions = {}): Promise<http.Server> => {
    const config = ConfigManager.getInstance().getConfig();
    const app = await createApp(options);
    setShuttingDown(false);

    //*************************************** */
    //              LISTENER
    //*************************************** */
    const server = http.createServer(app);
    httpServer = server;
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.SERVER.PORT, () => {
            server.off('error', reject);
            resolve();
        });
    });

    // Scheduled jobs of the modules (JOBS.ENABLED; in a PM2 cluster only the first process runs them;
    // a run is skipped while its module is off)
    moduleRegistry.registerJobs();
    startJobs();

    // The worker of the durable queue: one per process (every process of a cluster takes jobs)
    startQueueWorker();

    // A damaged FULLTEXT index of the RAG (after an abrupt shutdown of MariaDB) is told once, with its command; the start goes on
    void warnIfRagFulltextDamaged();

    // The configuration file is applied without a restart (each process of a cluster watches it on its own)
    startHotReload(options.hotReloadIntervalMs);

    debuggingMessage(`${config.COMPANY.NAME} - TenshiJS Service Start in Port ${config.SERVER.PORT}`);
    return server;
};

/**
 * SERVER.CONFIG_HOT_RELOAD (default true): watches the configuration file in use and
 * applies its changes without a restart. The log says what changed and what needs a restart,
 * never a value.
 */
export function startHotReload(intervalMs: number = 2000): void {
    const configManager = ConfigManager.getInstance();
    if (configManager.getConfig().SERVER.CONFIG_HOT_RELOAD === false) {
        return;
    }
    configManager.watchForChanges(undefined, intervalMs);
}

/** Stops the watcher of startHotReload (graceful shutdown, tests). */
export function stopHotReload(): void {
    ConfigManager.getInstance().stopWatching();
}


/** A connection accepted just before the close gets this long to send its request. */
const ACCEPTED_GRACE_MS = 1000;

/**
 * Stops accepting connections and resolves when the requests in course end (or at [timeoutMs]).
 *
 * http.Server.close() would also drop at once every connection without a request in course,
 * including one accepted a moment ago whose request has not arrived yet (in a cluster, the client
 * would get ECONNRESET during a reload). So only the listening socket is closed first; after a short
 * grace the idle keep-alive connections are closed (and again while the last requests end: each
 * answer carries "Connection: close").
 */
function closeServer(server: http.Server, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
        let done = false;
        let idleTimer: NodeJS.Timeout | null = null;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(deadline);
            clearTimeout(grace);
            if (idleTimer) clearInterval(idleTimer);
            resolve();
        };
        const deadline = setTimeout(() => {
            // Still open at the deadline: cut what is left
            server.closeAllConnections?.();
            finish();
        }, timeoutMs);
        deadline.unref?.();

        const grace = setTimeout(() => {
            server.closeIdleConnections?.();
            idleTimer = setInterval(() => server.closeIdleConnections?.(), 250);
            idleTimer.unref?.();
        }, Math.min(ACCEPTED_GRACE_MS, Math.max(0, timeoutMs - 100)));
        grace.unref?.();

        // Stop listening, keeping the open connections (net.Server.close, not http.Server.close)
        net.Server.prototype.close.call(server, () => finish());
    });
}


/**
 * Closes the TenshiJS service: /ready answers 503, it stops accepting connections, waits for the
 * requests in course (SERVER.SHUTDOWN_TIMEOUT_MS at most), stops the jobs and closes the database
 * pool. Useful to close the service programmatically (src/server.ts calls it on SIGTERM/SIGINT).
 * @param callback - Optional function executed when the service is closed.
 */
export const Shutdown = async (callback?: () => void): Promise<void> => {
    const config = ConfigManager.getInstance().getConfig();
    const timeoutMs = Math.max(1000, Number(config.SERVER.SHUTDOWN_TIMEOUT_MS) || 15000) - 500;
    setShuttingDown(true);

    const server = httpServer;
    httpServer = null;
    stopHotReload();
    await stopJobs(Math.min(10_000, timeoutMs));
    if (server) {
        await closeServer(server, timeoutMs);
    }
    // The jobs of the queue in course (one still running at the deadline keeps its lease and is taken
    // again by another process later: never lost)
    await stopQueueWorker(Math.min(10_000, timeoutMs));
    // The background subscribers of the events (they may still write to the database)
    await eventBus.drain(Math.min(5_000, timeoutMs));
    await closeCache();
    await Database.closeConnection();
    if (typeof callback === 'function') {
        callback();
    }
};
