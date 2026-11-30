import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";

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
    return [];
}
