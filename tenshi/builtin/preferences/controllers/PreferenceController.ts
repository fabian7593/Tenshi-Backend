import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { UserPreference } from "@TenshiJS/entity/UserPreference";
import { enabledFeatures, planCodeOf } from "@TenshiJS/features/FeatureFlags";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { PREFERENCE_RULES } from "@TenshiJS/builtin/preferences/utils/PreferenceErrorRules";

/** Message keys (tenshi/data/json/messages.json). */
const PREFERENCES_UPDATED = "PREFERENCES_UPDATED";

/*
    The settings of the logged-in user (its own data: no permission module, like the privacy
    routes): the preferences and the features that are on for it.
*/
export default class PreferenceController extends ActionController {

    constructor(private readonly preferences: PreferenceService = new PreferenceService()) {
        super(UserPreference);
    }

    /** GET /me/preferences -> { preferences: { key: value }, definitions: [{ key, type, values?, default }] } */
    async getMine(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction({ preferences: await this.preferences.getAll(viewer.userId), definitions: this.preferences.definitions() },
                ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** PUT /me/preferences { key: value, ... } (null = back to the default) */
    async updateMine(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction({ preferences: await this.preferences.update(viewer.userId, reqHandler.getRequest().body) }, PREFERENCES_UPDATED));
    }

    /** GET /features -> { features: [...], plan } the features on for the user (to show or hide parts of the front end) */
    async features(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const plan = await planCodeOf(jwt);
            return httpExec.successAction({ features: enabledFeatures(jwt, plan), plan }, ConstHTTPRequest.GET_ALL_SUCCESS);
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, PREFERENCE_RULES);
    }
}
