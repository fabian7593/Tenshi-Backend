import ConfigManager from "tenshi/config/ConfigManager";
import type { ReportRunOptions } from "tenshi/reports/ReportRunner";

/** The clock of the days of the reports: REPORTS.TIMEZONE, or the one of the plans. */
export function reportZone(): string {
    const config = ConfigManager.getInstance().getConfig();
    return config.REPORTS.TIMEZONE || config.PLANS?.TIMEZONE || "UTC";
}

/** How a query runs here; a file may have more rows than a screen ([rows]). */
export function reportRunOptions(rows?: number): ReportRunOptions {
    const { MAX_ROWS, TIMEOUT_MS } = ConfigManager.getInstance().getConfig().REPORTS;
    return { zone: reportZone(), maxRows: rows ?? MAX_ROWS, timeoutMs: TIMEOUT_MS };
}
