import { defineModule } from "@TenshiJS/modules/defineModule";
import { Log } from "@TenshiJS/entity/Log";
import LogRoutes from "@TenshiJS/builtin/log/routers/LogRoutes";
import { logPrivacyHandler } from "@TenshiJS/builtin/log/privacy/LogPrivacy";

/** Core module logs: the log of the backend and of the requests (table logs). Always on. */
export const logsModule = defineModule({
    name: "logs",
    version: "2.0.0",
    description: "The logs of the backend and of the requests",
    core: true,
    routes: () => [new LogRoutes()],
    entities: [Log],
    privacy: [logPrivacyHandler],
    permissions: [{ module: "LOG", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Read the logs" }],
});
