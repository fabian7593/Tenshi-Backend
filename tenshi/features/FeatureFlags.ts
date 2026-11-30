import { createHash } from "crypto";
import ConfigManager from "tenshi/config/ConfigManager";

/*
    Feature flags from FEATURE_FLAGS of the configuration (read on every check: a change applies
    without a restart), and the features a plan includes (plan_features of the database, set by the
    module billing with setPlanFeaturesSource:).

        "FEATURE_FLAGS": {
            "new_dashboard": { "ENABLED": true, "ROLES": ["<role code>"], "USERS": ["<user id>"], "PERCENTAGE": 20 }
        }

        isFeatureEnabled("new_dashboard", { id: user.id, role: user.role })      // in code
        router.get("/reports", requireFeature("new_dashboard"), handler)          // a route (404 when off)
        GET /features                                                             // what the front end shows

    A flag is on for a user when ENABLED is true and:
      - it has no targeting (no ROLES, no USERS, PERCENTAGE null): everybody;
      - or the user is in USERS, or its role is in ROLES, or its plan includes the feature;
      - or the user falls in the PERCENTAGE: a hash of "<flag>:<user id>" gives each user a fixed number
        from 0 to 99.99, so the same person always gets the same answer (and a different set of
        people for each flag), with no table to keep.
    ENABLED false turns it off for everybody, plans included (a kill switch). A feature a plan includes
    that is not in FEATURE_FLAGS is on for the users of that plan.
*/

/** The user as the flags see it (a JWTObject works). */
export interface FeatureUser {
    id?: string | number | null;
    role?: string | null;
}

/** 0 to 99.99: the fixed place of [userId] in the rollout of [flag]. */
export function rolloutBucket(flag: string, userId: string | number): number {
    const digest = createHash("sha256").update(`${flag}:${userId}`, "utf8").digest();
    return (digest.readUInt32BE(0) % 10000) / 100;
}

/** The features each plan includes (set by the module billing: plan_features of the database). */
type PlanFeaturesSource = (planCode: string) => ReadonlyArray<string>;
let planFeatures: PlanFeaturesSource = () => [];

/** How the features of a plan are found (the billing module sets it at start; from the database). */
export function setPlanFeaturesSource(source: PlanFeaturesSource): void {
    planFeatures = source;
}

function planIncludes(planCode: string | null | undefined, feature: string): boolean {
    return Boolean(planCode) && planFeatures(String(planCode)).includes(feature);
}

/** Whether [name] is on for [user] (on the plan [planCode], when it is known). */
export function isFeatureEnabled(name: string, user: FeatureUser | null = null, planCode: string | null = null): boolean {
    const flag = ConfigManager.getInstance().getConfig().FEATURE_FLAGS[name];
    const byPlan = planIncludes(planCode, name);
    if (!flag) return byPlan;
    if (!flag.ENABLED) return false;

    const userId = user?.id === undefined || user?.id === null ? null : String(user.id);
    if (userId !== null && flag.USERS.includes(userId)) return true;
    if (user?.role && flag.ROLES.includes(user.role)) return true;
    if (byPlan) return true;

    const targeted = flag.USERS.length > 0 || flag.ROLES.length > 0 || flag.PERCENTAGE !== null;
    if (!targeted) return true;
    return flag.PERCENTAGE !== null && userId !== null && rolloutBucket(name, userId) < flag.PERCENTAGE;
}

/** Every feature that is on for [user]: the flags of FEATURE_FLAGS and the features of its plan. */
export function enabledFeatures(user: FeatureUser | null, planCode: string | null = null): string[] {
    const config = ConfigManager.getInstance().getConfig();
    const names = new Set([...Object.keys(config.FEATURE_FLAGS), ...(planCode ? planFeatures(planCode) : [])]);
    return [...names].filter(name => isFeatureEnabled(name, user, planCode)).sort();
}

//*************************************** */
//   The plan of a user (set by billing)
//*************************************** */

type PlanResolver = (userId: string) => Promise<string | null>;

/** Without the module billing nobody has a plan. */
let planResolver: PlanResolver = async () => null;

/** How the plan of a user is found (the billing module sets it at start). */
export function setPlanResolver(resolver: PlanResolver): void {
    planResolver = resolver;
}

/** The plan of [user] (null without user). */
export async function planCodeOf(user: FeatureUser | null): Promise<string | null> {
    if (!user || user.id === undefined || user.id === null) return null;
    return planResolver(String(user.id));
}

/** isFeatureEnabled with the plan of the user read from its subscription. */
export async function isFeatureEnabledForUser(name: string, user: FeatureUser | null): Promise<boolean> {
    return isFeatureEnabled(name, user, await planCodeOf(user));
}
