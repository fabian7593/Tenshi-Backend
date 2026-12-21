import { Request, Response, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import ModulesController from "@TenshiJS/builtin/config/controllers/ModulesController";

/** Who sees which modules of the application are on (the admin gets it; never the admin of a company). */
export const MODULE_READ_PERMISSION = "module.read";

/**
 *   GET /app/modules   every module of the application, on or off, and since when (module.read)
 *
 * Read only: MODULES of tenshi-config.json is the only place that turns a module on or off.
 */
class ModulesRoutes extends GenericRoutes {
    constructor() {
        super(new ModulesController(), "/app");
    }

    protected initializeRoutes() {
        this.router.get(`${this.getRouterName()}/modules`, (req: Request, res: Response) => {
            const handler = new RequestHandlerBuilder(res, req).setMethod("listModules").requirePermission(MODULE_READ_PERMISSION).build();
            (this.getController() as ModulesController).list(handler);
        });

        this.describe("get", `${this.getRouterName()}/modules`, {
            summary: "The modules of the application: which are on, and since when",
            description: "For the read-only Modules screen of the super admin. MODULES of tenshi-config.json is the only place that turns a module on or off (live, no restart " +
                "for most); this list only shows it. state: on (it works), off (MODULES turns it off, or it is off by default), needs_restart (MODULES turns it on, but its " +
                "tables were not loaded at the start: restart the server), not_in_mode (on, but this kind of SaaS does not use it: organizations in single mode). core: always on. " +
                "since: when it was turned on or off, as tenshi_modules recorded it (null when unknown). description is the one the module declares, in English.",
            response: {
                type: "object",
                required: ["modules"],
                properties: {
                    modules: {
                        type: "array",
                        items: {
                            type: "object",
                            required: ["name", "description", "core", "state", "depends_on", "has_data", "since"],
                            properties: {
                                name: { type: "string", description: "The key in MODULES" },
                                description: { type: "string" },
                                core: { type: "boolean", description: "Always on: MODULES cannot turn it off" },
                                state: { type: "string", enum: ["on", "off", "needs_restart", "not_in_mode"] },
                                depends_on: { type: "array", items: { type: "string" }, description: "The modules it needs while it is on" },
                                has_data: { type: "boolean", description: "One of its tables has rows" },
                                since: { type: ["string", "null"], format: "date-time" },
                            },
                        },
                    },
                },
            },
            responseExample: {
                modules: [
                    { name: "users", description: "Accounts of the application", core: true, state: "on", depends_on: [], has_data: true, since: "2026-12-01T15:00:00.000Z" },
                    { name: "webhooks", description: "Signed notices to other systems when something happens", core: false, state: "on", depends_on: ["queue"], has_data: true, since: "2026-12-01T15:00:00.000Z" },
                    { name: "mcp", description: "MCP server and clients", core: false, state: "off", depends_on: [], has_data: false, since: null },
                ],
            },
        });
    }
}

export default ModulesRoutes;
