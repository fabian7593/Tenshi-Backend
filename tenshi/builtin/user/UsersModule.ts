import { defineModule } from "@TenshiJS/modules/defineModule";
import { User } from "@TenshiJS/entity/User";
import UserRoutes from "@TenshiJS/builtin/user/routers/UserRoutes";
import MeRoutes from "@TenshiJS/builtin/user/routers/MeRoutes";
import { userPrivacyHandler } from "@TenshiJS/builtin/user/privacy/UserPrivacy";
import { USER_DATASETS } from "@TenshiJS/builtin/user/reports/UserDatasets";

/** Core module users: the accounts and their profiles. Always on. */
export const usersModule = defineModule({
    name: "users",
    version: "2.0.0",
    description: "The accounts of the users and their profiles",
    core: true,
    // /user/* manages accounts (permissions); /me/profile and /me/password are the account of the user itself (any JWT)
    routes: () => [new UserRoutes(), new MeRoutes()],
    entities: [User],
    privacy: [userPrivacyHandler],
    // 3.1.25: what it opens to the reports (module reports)
    datasets: USER_DATASETS,
    permissions: [{ module: "USER", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the users" }],
    auditedActions: ["user.role_changed", "user.profile_updated", "user.email_change_requested", "user.email_changed", "user.email_status_changed"],
});
