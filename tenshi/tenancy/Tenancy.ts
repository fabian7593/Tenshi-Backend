import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { isDomainTarget } from "tenshi/tenancy/CustomDomain";

/*
    Single or multi-tenant: TENANCY.MODE of the configuration.

      single (default)  one organization: everything works as always. Nothing of this folder runs
                        on a request (no extra query, no extra cost).
      multi             organizations, members and invitations (module organizations). The token
                        carries the active organization; GenericRepository filters the rows of the
                        tenant entities by it (TenantContext.ts, TenantEntities.ts).

    TENANCY.MODE is a restart key: the process keeps the mode it read when the app started
    (fixTenancyModeAtStart, called by createApp), so a hot reload never switches it half way.
*/

export type TenancyMode = "single" | "multi";

const MODES: ReadonlyArray<string> = ["single", "multi"];
const SUB_ACCOUNT_BILLINGS: ReadonlyArray<string> = ["parent", "each"];
const SUB_ACCOUNT_CREDITS: ReadonlyArray<string> = ["shared", "own"];
const AGENCY_OWNER_ACCESS: ReadonlyArray<string> = ["all", "none"];

// The mode of this process, fixed at start (null before: the configuration in use decides)
let modeAtStart: TenancyMode | null = null;

/** The mode written in [config] ("single" when it is not "multi"). */
export function tenancyModeIn(config: AppConfig | null | undefined): TenancyMode {
    return config?.TENANCY?.MODE === "multi" ? "multi" : "single";
}

/** The mode of this process. */
export function tenancyMode(): TenancyMode {
    return modeAtStart ?? tenancyModeIn(ConfigManager.getInstance().getConfig());
}

/** Whether this process runs in multi-tenant mode. */
export function isMultiTenant(): boolean {
    return tenancyMode() === "multi";
}

/** The app started: from now on this process keeps the mode of the configuration in use. */
export function fixTenancyModeAtStart(config: AppConfig = ConfigManager.getInstance().getConfig()): TenancyMode {
    modeAtStart = tenancyModeIn(config);
    return modeAtStart;
}

/** Tests only: force a mode (null = follow the configuration again). */
export function setTenancyModeForTests(mode: TenancyMode | null): void {
    modeAtStart = mode;
}

/** What makes the TENANCY section impossible (empty = it can start). Checked at start and on a hot reload. */
export function tenancyProblems(config: AppConfig): string[] {
    const mode = String((config as any)?.TENANCY?.MODE ?? "single");
    if (!MODES.includes(mode)) {
        return [`TENANCY.MODE "${mode.slice(0, 30)}" must be "single" or "multi"`];
    }
    if (mode === "multi" && (config as any)?.MODULES?.organizations === false) {
        return ["TENANCY.MODE = \"multi\" needs the module organizations: set MODULES.organizations to true (or remove it)"];
    }
    // The agency shape: who pays for the client workspaces must be one of the two ways (a typo never chooses for you)
    const billing = String((config as any)?.TENANCY?.SUB_ACCOUNT_BILLING ?? "parent");
    if (!SUB_ACCOUNT_BILLINGS.includes(billing)) {
        return [`TENANCY.SUB_ACCOUNT_BILLING "${billing.slice(0, 30)}" must be "parent" or "each"`];
    }
    // Whose credits those workspaces use: the same, never chosen by a typo
    const credits = String((config as any)?.TENANCY?.SUB_ACCOUNT_CREDITS ?? "shared");
    if (!SUB_ACCOUNT_CREDITS.includes(credits)) {
        return [`TENANCY.SUB_ACCOUNT_CREDITS "${credits.slice(0, 30)}" must be "shared" or "own"`];
    }
    const cap = (config as any)?.TENANCY?.MAX_CLIENT_WORKSPACES;
    if (cap !== undefined && !(typeof cap === "number" && Number.isInteger(cap) && cap >= 0 && cap <= 10_000)) {
        return [`TENANCY.MAX_CLIENT_WORKSPACES must be a whole number from 0 to 10000 (0 = no limit)`];
    }
    // 2.1p: the rule the owners of an agency get with its first workspace ("all") or none ("none"); a typo never chooses for you
    const ownerAccess = String((config as any)?.TENANCY?.AGENCY_OWNER_ACCESS ?? "all");
    if (!AGENCY_OWNER_ACCESS.includes(ownerAccess)) {
        return [`TENANCY.AGENCY_OWNER_ACCESS "${ownerAccess.slice(0, 30)}" must be "all" or "none"`];
    }
    // 2.1q, the custom domains: part of the white label, and the customers need a name to point their CNAME to
    const target = String((config as any)?.TENANCY?.CUSTOM_DOMAIN_TARGET ?? "");
    if (target !== "" && !isDomainTarget(target)) {
        return [`TENANCY.CUSTOM_DOMAIN_TARGET "${target.slice(0, 60)}" must be a host name like "domains.mysaas.com" (no https://, port or path)`];
    }
    if ((config as any)?.TENANCY?.CUSTOM_DOMAINS === true) {
        if ((config as any)?.TENANCY?.ORG_BRANDING !== "white_label") {
            return ["TENANCY.CUSTOM_DOMAINS = true needs TENANCY.ORG_BRANDING = \"white_label\" (a custom domain is part of the white label)"];
        }
        if (target === "") {
            return ["TENANCY.CUSTOM_DOMAINS = true needs TENANCY.CUSTOM_DOMAIN_TARGET: the name your customers point their CNAME to, like \"domains.mysaas.com\""];
        }
    }
    return [];
}
