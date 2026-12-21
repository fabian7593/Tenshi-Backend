import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { UserPreference } from "@TenshiJS/entity/UserPreference";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { getPlanCatalog } from "@TenshiJS/billing/PlanCatalog";
import { textIn } from "@TenshiJS/i18n/Translations";
import { roleTextIn } from "@TenshiJS/rbac/RoleTexts";
import { describeFeatureFlags, PlanOfFlags } from "@TenshiJS/features/FeatureFlagCatalog";

/*
    GET /features/flags (see FeatureFlagRoutes.ts): every feature flag described for the read-only screen of the super admin.
    Nothing here changes a flag: FEATURE_FLAGS of the configuration does.
*/
export default class FeatureFlagController extends ActionController {

    constructor() {
        super(UserPreference);
    }

    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const language = this.textLanguage(reqHandler);
            const flags = ConfigManager.getInstance().getConfig().FEATURE_FLAGS;
            let plans: PlanOfFlags[] = [];
            if (moduleRegistry.isActive("billing")) {
                const snapshot = await getPlanCatalog().snapshot();
                plans = snapshot.plans.map(plan => ({ code: plan.code, name: textIn(plan, language).name, features: plan.features }));
            }
            const codes = [...new Set(Object.values(flags).flatMap(flag => flag.ROLES))];
            const roles: any[] = codes.length === 0 ? [] : await (await Database.getInstance()).query(
                "SELECT code, name, description, texts_key FROM roles WHERE code IN (?)", [codes]);
            const roleName = (code: string): string => {
                const role = roles.find(row => row.code === code);
                return role ? roleTextIn({ name: role.name, description: role.description, textsKey: role.texts_key }, language).name : code;
            };
            return httpExec.successAction({ flags: describeFeatureFlags(flags, plans, roleName, language) }, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.httpExec(reqHandler).generalError(error, reqHandler.getMethod(), this.getControllerName());
    }
}
