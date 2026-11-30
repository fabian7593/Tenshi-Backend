import { defineModule } from "@TenshiJS/modules/defineModule";
import { User } from "@TenshiJS/entity/User";
import UserRoutes from "@TenshiJS/builtin/user/routers/UserRoutes";
import { userPrivacyHandler } from "@TenshiJS/builtin/user/privacy/UserPrivacy";

/** Core module users: the accounts and their profiles. Always on. */
export const usersModule = defineModule({
    name: "users",
    version: "2.0.0",
    description: "The accounts of the users and their profiles",
    core: true,
    routes: () => [new UserRoutes()],
    entities: [User],
    privacy: [userPrivacyHandler],
    permissions: [{ module: "USER", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the users" }],
    auditedActions: ["user.role_changed"],
});
