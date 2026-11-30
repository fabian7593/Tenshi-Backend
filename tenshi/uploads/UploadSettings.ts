import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { currentOrganizationId, requiredTenant } from "tenshi/tenancy/TenantContext";

/*
    The limits and the owner of the large files.

    The size of one file is a limit of the plan in the database, plan_limits (metric
    "uploads.max_file_mb"), edited by the admin of the plans. An owner whose plan has no such limit
    (or without the module billing) gets UPLOADS.DEFAULT_MAX_FILE_MB. A plan limit of 0 allows no
    upload at all.
*/

/** The plan limit (plan_limits.metric) of the largest file of a plan, in MB. */
export const MAX_FILE_MB_METRIC = "uploads.max_file_mb";

/** S3 refuses a multipart upload with a part below 5 MB (except the last one). */
export const S3_MIN_PART_MB = 5;

const BYTES_PER_MB = 1024 * 1024;

/** Bytes of each part a client sends (UPLOADS.CHUNK_SIZE_MB). */
export function chunkSizeBytes(config: AppConfig = ConfigManager.getInstance().getConfig()): number {
    return Math.floor(config.UPLOADS.CHUNK_SIZE_MB * BYTES_PER_MB);
}

/**
 * What makes UPLOADS impossible with the file storage in use (empty = fine). A start with a problem
 * stops with this message, and a change of the file while the server runs is refused.
 */
export function uploadsProblems(config: AppConfig): string[] {
    if (config.FILE_STORAGE?.PROVIDER === "s3" && config.UPLOADS.CHUNK_SIZE_MB < S3_MIN_PART_MB) {
        return [`UPLOADS.CHUNK_SIZE_MB is ${config.UPLOADS.CHUNK_SIZE_MB} and must be ${S3_MIN_PART_MB} or more with FILE_STORAGE.PROVIDER "s3" (S3 refuses smaller parts)`];
    }
    return [];
}

/** The largest file (bytes) the plan of [userId] allows. */
export async function maxFileBytesOf(userId: string): Promise<number> {
    // Loaded here: the billing code reads the database, and this file is imported by the config checks
    const { planCodeOf } = require("tenshi/features/FeatureFlags");
    const { limitOf } = require("tenshi/billing/Plans");
    const plan: string | null = await planCodeOf({ id: userId });
    const limit: number | null = await limitOf(plan, MAX_FILE_MB_METRIC);
    const megabytes = limit ?? ConfigManager.getInstance().getConfig().UPLOADS.DEFAULT_MAX_FILE_MB;
    return Math.floor(megabytes * BYTES_PER_MB);
}

/** Who owns what [userId] uploads: the user (single mode) or the organization of the request (multi). */
export function uploadOwnerOf(userId: string): { ownerId: string; tenantId: string | null } {
    if (!isMultiTenant()) return { ownerId: userId, tenantId: null };
    const organizationId = requiredTenant("Upload");
    // Inside withoutTenant (a job): no organization, the rows carry their own
    return organizationId === null ? { ownerId: userId, tenantId: currentOrganizationId() } : { ownerId: organizationId, tenantId: organizationId };
}
