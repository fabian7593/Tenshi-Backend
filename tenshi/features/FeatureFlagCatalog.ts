import type { FeatureFlagConfig } from "tenshi/config/ConfigManager";
import { projectText } from "tenshi/i18n/ProjectTexts";

/*
    Phase 4, step 7: every feature flag described for people, for the read-only Feature flags screen of the super admin (GET
    /features/flags). The flags change only in FEATURE_FLAGS of the configuration of the project; this only reads them.

    Who gets a flag (the same rule as isFeatureEnabled, FeatureFlags.ts):
      off          ENABLED false: nobody, the plans that include it neither
      everyone     ENABLED true without ROLES, USERS or PERCENTAGE
      some         ENABLED true for some roles, some people, a share of the people and/or the plans that include it
      plans_only   not in FEATURE_FLAGS: only the people of the plans that include it

    It never answers the ids of the people of USERS: only how many there are.
*/

export type FlagReach = "off" | "everyone" | "some" | "plans_only";

export interface FlagDescription {
    name: string;
    /** Its name for people, when the project gave one (NAME); null = the screen says it its own way */
    label: string | null;
    description: string;
    reach: FlagReach;
    /** The roles that always get it, with their names */
    roles: Array<{ code: string; name: string }>;
    /** How many people always get it (USERS) */
    people: number;
    /** The share of the other people that get it (0 to 100), or null */
    percentage: number | null;
    /** The plans that include it, with their names */
    plans: Array<{ code: string; name: string }>;
}

export interface PlanOfFlags {
    code: string;
    name: string;
    features: ReadonlyArray<string>;
}

/** Every flag of [flags] and every feature of [plans], described; sorted by name. */
export function describeFeatureFlags(
    flags: Record<string, FeatureFlagConfig>,
    plans: ReadonlyArray<PlanOfFlags>,
    roleName: (code: string) => string,
    language: string = "en",
): FlagDescription[] {
    const plansOf = (name: string) => plans.filter(plan => plan.features.includes(name)).map(plan => ({ code: plan.code, name: plan.name }));
    const names = new Set([...Object.keys(flags), ...plans.flatMap(plan => plan.features)]);
    return [...names].sort().map(name => {
        const flag = flags[name];
        const included = plansOf(name);
        if (flag === undefined) {
            return { name, label: null, description: "", reach: "plans_only", roles: [], people: 0, percentage: null, plans: included };
        }
        const targeted = flag.ROLES.length > 0 || flag.USERS.length > 0 || flag.PERCENTAGE !== null;
        const reach: FlagReach = !flag.ENABLED ? "off" : targeted ? "some" : "everyone";
        return {
            name,
            label: projectText(flag.NAME, language, "") || null,
            description: projectText(flag.DESCRIPTION, language, ""),
            reach,
            roles: flag.ROLES.map(code => ({ code, name: roleName(code) })),
            people: flag.USERS.length,
            percentage: flag.PERCENTAGE,
            plans: included,
        };
    });
}
