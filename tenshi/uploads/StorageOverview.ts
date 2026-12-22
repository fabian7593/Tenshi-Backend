import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isModuleEnabled } from "tenshi/modules/ModuleRegistry";
import type { Language } from "tenshi/i18n/Languages";
import { textIn } from "tenshi/i18n/Translations";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { MAX_FILE_MB_METRIC } from "tenshi/uploads/UploadSettings";

/*
    The files of the whole platform, for the super admin (Operations, Files): the space the finished uploads take, the
    uploads still in progress, the companies that use the most, and the limits (the configuration and each plan). It reads
    the table uploads of every company with plain SQL: it is a view of the platform, never of one company.
*/

/** The companies the overview lists, the largest first. */
export const TOP_OWNERS = 10;

export interface StorageOverview {
    provider: string;
    /** Finished uploads still kept (not deleted) */
    used_bytes: number;
    files: number;
    /** Uploads not finished yet (active or paused) */
    in_progress: { count: number; bytes: number };
    /** The companies (multi-tenant) or people (single) that use the most */
    top_owners: Array<{ id: string; name: string | null; used_bytes: number; files: number }>;
    limits: {
        default_max_file_mb: number;
        chunk_size_mb: number;
        resumable_threshold_mb: number;
        expiration_hours: number;
        import_max_errors: number;
        import_preview_rows: number;
    };
    /** The largest file of each plan (null: the plan has no limit of its own, DEFAULT_MAX_FILE_MB applies); empty without billing */
    plans: Array<{ code: string; name: string; max_file_mb: number | null }>;
}

const toNumber = (value: unknown): number => Number(value ?? 0) || 0;

export async function storageOverview(language: Language | null = null): Promise<StorageOverview> {
    const config = ConfigManager.getInstance().getConfig();
    const dataSource = await Database.getInstance();
    const [used] = await dataSource.query(
        "SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM uploads WHERE status = 'complete' AND is_deleted = 0");
    const [open] = await dataSource.query(
        "SELECT COUNT(*) AS count, COALESCE(SUM(bytes_received), 0) AS bytes FROM uploads WHERE status IN ('active', 'paused') AND is_deleted = 0");
    const owners: Array<{ owner_id: string; files: unknown; bytes: unknown }> = await dataSource.query(
        "SELECT owner_id, COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM uploads WHERE status = 'complete' AND is_deleted = 0 " +
        "GROUP BY owner_id ORDER BY bytes DESC LIMIT ?", [TOP_OWNERS]);
    const names = new Map<string, string>();
    const ids = owners.map(owner => String(owner.owner_id));
    if (ids.length > 0) {
        // The owner is a company in multi-tenant mode and a person otherwise
        const rows: Array<{ id: string; name: string }> = isMultiTenant()
            ? await dataSource.query("SELECT id, name FROM organizations WHERE id IN (?)", [ids]).catch(() => [])
            : await dataSource.query("SELECT id, TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))) AS name FROM users WHERE id IN (?)", [ids]).catch(() => []);
        for (const row of rows) names.set(String(row.id), String(row.name));
    }
    return {
        provider: config.FILE_STORAGE.PROVIDER,
        used_bytes: toNumber(used?.bytes),
        files: toNumber(used?.files),
        in_progress: { count: toNumber(open?.count), bytes: toNumber(open?.bytes) },
        top_owners: owners.map(owner => ({
            id: String(owner.owner_id), name: names.get(String(owner.owner_id)) || null, used_bytes: toNumber(owner.bytes), files: toNumber(owner.files),
        })),
        limits: {
            default_max_file_mb: config.UPLOADS.DEFAULT_MAX_FILE_MB,
            chunk_size_mb: config.UPLOADS.CHUNK_SIZE_MB,
            resumable_threshold_mb: config.UPLOADS.RESUMABLE_THRESHOLD_MB,
            expiration_hours: config.UPLOADS.EXPIRATION_HOURS,
            import_max_errors: config.UPLOADS.IMPORT_MAX_ERRORS,
            import_preview_rows: config.UPLOADS.IMPORT_PREVIEW_ROWS,
        },
        plans: await planLimits(language),
    };
}

/** The largest file of each plan that is not archived (none without the module billing). */
async function planLimits(language: Language | null): Promise<StorageOverview["plans"]> {
    if (!isModuleEnabled("billing")) return [];
    try {
        // Loaded here: the billing code reads the database, and this file must not need it when billing is off
        const { planCatalog } = require("tenshi/billing/Plans");
        const catalog = await planCatalog();
        return catalog.plans
            .filter((plan: any) => plan.status !== "archived")
            .map((plan: any) => ({ code: String(plan.code), name: String(textIn(plan, language).name), max_file_mb: plan.limits?.[MAX_FILE_MB_METRIC] ?? null }));
    } catch {
        return [];
    }
}
