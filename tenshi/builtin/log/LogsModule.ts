import { defineModule } from "@TenshiJS/modules/defineModule";
import { Log } from "@TenshiJS/entity/Log";
import LogRoutes from "@TenshiJS/builtin/log/routers/LogRoutes";
import LogSearchRoutes from "@TenshiJS/builtin/log/routers/LogSearchRoutes";
import { logPrivacyHandler } from "@TenshiJS/builtin/log/privacy/LogPrivacy";

/** Core module logs: the log of the backend and of the requests (table logs), and GET /logs for the Logs screen of the super admin. Always on. */
export const logsModule = defineModule({
    name: "logs",
    version: "2.0.0",
    description: "The logs of the backend and of the requests",
    core: true,
    routes: () => [new LogRoutes(), new LogSearchRoutes()],
    entities: [Log],
    privacy: [logPrivacyHandler],
    permissions: [{ module: "LOG", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Read the logs" }],
});
