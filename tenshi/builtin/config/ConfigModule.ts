import { defineModule } from "@TenshiJS/modules/defineModule";
import { TenshiModule } from "@TenshiJS/entity/TenshiModule";
import { registerConfigReactions } from "@TenshiJS/config/ConfigReactions";
import { followModuleSwitches } from "@TenshiJS/modules/ModuleStateRepository";
import ModulesRoutes, { MODULE_READ_PERMISSION } from "@TenshiJS/builtin/config/routers/ModulesRoutes";

/**
 * Core module config: the configuration applied without a restart (tenshi/config) and the state of
 * the modules (table tenshi_modules), and GET /app/modules for the read-only Modules screen of the super admin. Always on.
 */
export const configModule = defineModule({
    name: "config",
    version: "2.0.0",
    description: "The configuration (hot reload) and the state of the modules",
    core: true,
    entities: [TenshiModule],
    routes: () => [new ModulesRoutes()],
    permissions: [
        { key: MODULE_READ_PERMISSION, description: "See which modules of the application are on (they change only in tenshi-config.json)" },
    ],
    subscribers: (bus) => {
        // A configuration change empties the caches of the factories (AI, email, files, OAuth, payments, roles)
        registerConfigReactions(bus);
        // A module turned on or off without a restart: its dates in tenshi_modules
        followModuleSwitches(bus);
    },
    auditedActions: ["config.changed"],
});
