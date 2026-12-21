import { Request, Response, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import FeatureFlagController from "@TenshiJS/builtin/preferences/controllers/FeatureFlagController";

/**
 * Who reads the feature flags: the same people who see the modules (module.read, of the platform). Flags and modules are both
 * switches of the project: they change only in its configuration.
 */
export const FEATURE_FLAGS_READ_PERMISSION = "module.read";

/**
 * Phase 4, step 7: the read-only Feature flags screen of the super admin.
 *
 *   GET /features/flags     every flag described: who gets it (nobody, everyone, some roles, people, a share, some plans)
 */
class FeatureFlagRoutes extends GenericRoutes {
    constructor() {
        super(new FeatureFlagController(), "/features");
    }

    protected initializeRoutes() {
        this.router.get(`${this.getRouterName()}/flags`, (req: Request, res: Response) =>
            (this.getController() as FeatureFlagController).list(
                new RequestHandlerBuilder(res, req).setMethod("listFeatureFlags").requirePermission(FEATURE_FLAGS_READ_PERMISSION).build()));

        this.describe("get", `${this.getRouterName()}/flags`, {
            summary: "Every feature flag, described (read only, for the super admin)",
            description: "FEATURE_FLAGS of the configuration is the only place that changes a flag; this list only shows it. reach: off (ENABLED false: nobody, the " +
                "plans neither), everyone, some (some roles, some people, a share of the people and/or the plans that include it) or plans_only (not in " +
                "FEATURE_FLAGS: only the plans that include it). people is how many user ids FEATURE_FLAGS lists (never the ids). label is its name for people (NAME), null without one. Texts, role and plan names in the " +
                "language of Accept-Language. Needs module.read (the permission of GET /app/modules).",
            response: {
                type: "object", required: ["flags"], properties: {
                    flags: {
                        type: "array", items: {
                            type: "object", properties: {
                                name: { type: "string" }, label: { type: ["string", "null"] }, description: { type: "string" },
                                reach: { type: "string", enum: ["off", "everyone", "some", "plans_only"] },
                                roles: { type: "array", items: { type: "object", properties: { code: { type: "string" }, name: { type: "string" } } } },
                                people: { type: "integer" }, percentage: { type: ["number", "null"] },
                                plans: { type: "array", items: { type: "object", properties: { code: { type: "string" }, name: { type: "string" } } } },
                            },
                        },
                    },
                },
            },
            responseExample: {
                flags: [
                    { name: "branding", label: null, description: "Only for the plans that include it", reach: "some", roles: [], people: 0, percentage: 0, plans: [{ code: "pro", name: "Pro" }] },
                    { name: "new_dashboard", label: "The new dashboard", description: "Half of the people see it", reach: "some", roles: [], people: 0, percentage: 50, plans: [] },
                    { name: "beta_reports", label: null, description: "", reach: "off", roles: [], people: 0, percentage: null, plans: [] },
                ],
            },
        });
    }
}

export default FeatureFlagRoutes;
