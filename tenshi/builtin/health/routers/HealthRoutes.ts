import { Router, Request, Response } from "express";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { isShuttingDown } from "@TenshiJS/utils/ShutdownState";
import { noProbe } from "@TenshiJS/openapi/RouteProbe";

/** Liveness route: no JWT, no API key, no database (for Docker / load balancer health checks). */
export const HEALTH_PATH = "/health";

/** Readiness route: no JWT, no API key; 200 when the database answers, 503 otherwise or while closing. */
export const READY_PATH = "/ready";

/** How long /ready waits for the database. */
const READY_TIMEOUT_MS = 2000;

/**
 * The health checks (core module health). They are mounted before the maintenance mode, the rate
 * limit and the JWT and API key checks, so a load balancer can always reach them:
 *
 *   GET /health   200 { status: "ok" } while the process runs
 *   GET /ready    200 when the database answers; 503 when it does not, or while the process closes
 */
export default class HealthRoutes {
    private readonly router: Router = Router();

    constructor() {
        // Protocol routes (probes of the orchestrator): they do not use the builder, so they are marked noProbe()
                this.router.get(HEALTH_PATH, noProbe((req: Request, res: Response) => {
            res.status(200).json({ status: "ok" });
        }));

        this.router.get(READY_PATH, noProbe(async (req: Request, res: Response) => {
            if (isShuttingDown()) {
                return res.status(503).json({ status: "shutting_down", checks: { database: "skipped" } });
            }
            const database = await Database.ping(READY_TIMEOUT_MS);
            res.status(database ? 200 : 503).json({ status: database ? "ready" : "unavailable", checks: { database: database ? "up" : "down" } });
        }));
    }

    getRouter(): Router {
        return this.router;
    }
}
