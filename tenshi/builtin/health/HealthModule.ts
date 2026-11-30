import { defineModule } from "@TenshiJS/modules/defineModule";
import HealthRoutes from "@TenshiJS/builtin/health/routers/HealthRoutes";

/**
 * Core module health: GET /health and GET /ready, mounted before the maintenance mode, the rate
 * limit and the JWT and API key checks. Always on.
 */
export const healthModule = defineModule({
    name: "health",
    version: "2.0.0",
    description: "GET /health and GET /ready for load balancers and Docker",
    core: true,
    mountsBeforeSecurity: true,
    routes: () => [new HealthRoutes()],
});
