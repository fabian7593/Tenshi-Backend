import { Request, Response, NextFunction } from 'express';
import HttpAction from 'tenshi/helpers/HttpAction';
import { ConstStatusJson } from 'tenshi/consts/Const';
import { isFeatureEnabledForUser } from 'tenshi/features/FeatureFlags';

/*
    Routes that exist only while a feature is on. The flag is read on EVERY request, so a feature is
    turned on or off by editing the configuration, without a restart (see ConfigManager.reload).

    Two ways to say which feature:

        // A switch of the configuration: the same answer for everybody (the modules of MODULES
        // need nothing: their routes are behind the gate of tenshi/modules/ModuleRoutes.ts)
        this.router.use("/reports", requireFeature(() => config.REPORTS.ENABLED === true, "FEATURE_DISABLED"));

        // A feature flag of FEATURE_FLAGS (roles, users, percentage, plans): the answer depends on the user
        this.router.get("/reports/new", requireFeature("new_dashboard"), handler);

    When the feature is off the route answers 404 with [messageKey] (a key of messages.json that says
    what to do), as if the route did not exist.
*/
export function requireFeature(feature: string | (() => boolean), messageKey: string = "FEATURE_DISABLED") {
    return async function featureFlagMiddleware(req: Request, res: Response, next: NextFunction) {
        const isOn = typeof feature === "function"
            ? feature()
            : await isFeatureEnabledForUser(feature, res.locals?.jwtData ?? null).catch(() => false);
        if (isOn) {
            return next();
        }
        return new HttpAction(res).dynamicError(ConstStatusJson.NOT_FOUND, messageKey);
    };
}
