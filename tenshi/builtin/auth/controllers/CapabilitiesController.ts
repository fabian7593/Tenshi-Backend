import { RequestHandler } from "@TenshiJS/modules/index";
import GenericController from "@TenshiJS/generics/Controller/GenericController";
import { config } from "@TenshiJS/index";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { CAPABILITIES_CACHE_SECONDS, capabilities } from "@TenshiJS/builtin/auth/services/CapabilitiesService";

/** GET /app/capabilities: what the backend offers, before any sign-in (see CapabilitiesRoutes.ts). */
export default class CapabilitiesController extends GenericController {

    constructor() {
        super(User, new UserRepository());
    }

    async get(reqHandler: RequestHandler): Promise<any> {
        const res = reqHandler.getResponse();
        // The same for everybody: a browser or a proxy may keep it for a few seconds
        res.setHeader("Cache-Control", `public, max-age=${CAPABILITIES_CACHE_SECONDS}`);
        return res.locals.httpExec.successAction(capabilities(config), ConstMessagesJson.CAPABILITIES_SUCCESS);
    }
}