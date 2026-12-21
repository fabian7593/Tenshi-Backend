import crypto from "crypto";
import ConfigManager from "tenshi/config/ConfigManager";
import { Upload, UploadStatus } from "tenshi/entity/Upload";
import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { jobQueue } from "tenshi/queue/JobQueue";
import { withoutTenant } from "tenshi/tenancy/TenantContext";
import { UploadRepository } from "tenshi/uploads/UploadRepository";
import { chunkSizeBytes, maxFileBytesOf, uploadOwnerOf } from "tenshi/uploads/UploadSettings";
import { DEFAULT_UPLOAD_TARGET, uploadTarget } from "tenshi/uploads/UploadTargets";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    The life of an upload. The bytes travel through the tus protocol (tenshi/uploads/
    TusServer.ts); this service keeps the row of the table uploads in step:

        create (POST)  -> active      the row exists, with the owner, the size and the expiry
        each part      -> active      bytes_received grows and the expiry slides forward
        pause          -> paused      no part is accepted until it is resumed
        resume         -> active      a new expiry; the client asks the offset (HEAD) and goes on
        last byte      -> complete    the checksum is verified and the target (a document) is made
        cancel         -> canceled    the pieces are deleted
        time over      -> expired     the cleanup job deletes the pieces (never of a complete one)
*/

/** A refusal in the words of the tus protocol (status and text), also used by the routes. */
export class UploadError extends RuleError<"NOT_FOUND" | "INVALID_STATE" | "TOO_LARGE" | "CHECKSUM_MISMATCH" | "INVALID_REQUEST" | "PAUSED" | "EXPIRED"> {
    constructor(code: "NOT_FOUND" | "INVALID_STATE" | "TOO_LARGE" | "CHECKSUM_MISMATCH" | "INVALID_REQUEST" | "PAUSED" | "EXPIRED",
                message: string, readonly statusCode: number) {
        super(code, message);
    }
}

/** Who acts on an upload. */
export interface UploadActor {
    userId: string;
    /** "all" = the uploads of everybody in the organization (an admin); "own" = only its own */
    scope: "own" | "all";
}

/** The states that still accept parts. */
const OPEN_STATES: ReadonlyArray<UploadStatus> = ["active", "paused"];

/** The metadata of an upload that tus gives the hooks (name -> text). */
export type UploadMetadata = Record<string, string | null | undefined>;

/** The hex id inside the tus id ("uploads/ab12..." -> "ab12..."). */
export function uploadIdOf(tusId: string): string {
    return tusId.replace(/^uploads\//, "");
}

/** "sha256:<hex>" or a bare hex of 64 characters -> "sha256:<hex>" (lower case); null when it is neither. */
export function normalizeChecksum(value: string | null | undefined): string | null {
    const text = String(value ?? "").trim().toLowerCase();
    const match = /^(?:sha256[:= ])?([a-f0-9]{64})$/.exec(text);
    return match ? `sha256:${match[1]}` : null;
}

/** The SHA-256 of a file of the storage, read as a stream (never the whole file in memory). */
export async function computeChecksum(storageKey: string): Promise<string> {
    const file = await getFileStorage().read(storageKey);
    if (file === null) throw new UploadError("NOT_FOUND", "The file is not in the storage", 404);
    const hash = crypto.createHash("sha256");
    for await (const chunk of file.stream) hash.update(chunk as Buffer);
    return `sha256:${hash.digest("hex")}`;
}

/** The job that computes the checksum of a file that was uploaded without an announced one. */
export const CHECKSUM_JOB = "uploads:checksum";

export class UploadService {
    constructor(private readonly repository: UploadRepository = new UploadRepository()) {}

    private expiryFrom(now: Date): Date {
        return new Date(now.getTime() + ConfigManager.getInstance().getConfig().UPLOADS.EXPIRATION_HOURS * 3600_000);
    }

    /** What a client needs to choose between the normal upload and the resumable one. */
    async settingsFor(userId: string): Promise<{ chunk_size_bytes: number; chunk_size_mb: number; resumable_threshold_mb: number; max_file_bytes: number; max_file_mb: number; endpoint: string; provider: string }> {
        const config = ConfigManager.getInstance().getConfig();
        const maxBytes = await maxFileBytesOf(userId);
        return {
            chunk_size_bytes: chunkSizeBytes(config),
            chunk_size_mb: config.UPLOADS.CHUNK_SIZE_MB,
            resumable_threshold_mb: config.UPLOADS.RESUMABLE_THRESHOLD_MB,
            max_file_bytes: maxBytes,
            max_file_mb: Math.floor(maxBytes / (1024 * 1024)),
            endpoint: "/uploads/files",
            provider: config.FILE_STORAGE.PROVIDER,
        };
    }

    /**
     * A new upload (the POST of tus, before the storage creates the file): checks the size against the
     * plan and writes the row. Throws UploadError (413 too large, 400 without a size).
     */
    async register(userId: string, tusId: string, size: number | undefined, metadata: UploadMetadata, now: Date = new Date()): Promise<Upload> {
        if (size === undefined || !Number.isInteger(size) || size < 1) {
            throw new UploadError("INVALID_REQUEST", "Upload-Length is required and must be 1 byte or more", 400);
        }
        if (size > await maxFileBytesOf(userId)) {
            throw new UploadError("TOO_LARGE", "The file is larger than the limit of your plan", 413);
        }
        const target = String(metadata.target ?? DEFAULT_UPLOAD_TARGET);
        if (uploadTarget(target) === null) {
            throw new UploadError("INVALID_REQUEST", `Unknown upload target "${target.slice(0, 50)}"`, 400);
        }
        const announced = metadata.checksum ? normalizeChecksum(metadata.checksum) : null;
        if (metadata.checksum && announced === null) {
            throw new UploadError("INVALID_REQUEST", "The checksum must be sha256:<64 hex characters>", 400);
        }

        const owner = uploadOwnerOf(userId);
        const manager = await this.repository.getEntityManager();
        const row = manager.create(Upload, {
            upload_id: uploadIdOf(tusId), storage_key: tusId, owner_id: owner.ownerId, tenant_id: owner.tenantId, user_id: userId,
            file_name: String(metadata.filename ?? metadata.name ?? "file").slice(0, 350),
            content_type: metadata.filetype ? String(metadata.filetype).slice(0, 150) : null,
            size, bytes_received: 0, status: "active", checksum: announced, target,
            metadata: JSON.stringify(Object.fromEntries(Object.entries(metadata).filter(([, value]) => typeof value === "string"))),
            expires_at: this.expiryFrom(now),
        });
        return manager.save(Upload, row);
    }

    /**
     * Checks that [actor] may send a part of upload [uploadId] now and returns its row. Throws a
     * 404 (not found, or of another organization or user), 423 (paused), 410 (over, canceled, finished) or,
     * for a "part" (about to be written), 413 (the file is over the limit of the plan now). "ask" is a
     * HEAD: it also accepts a finished upload; "end" is the DELETE of tus.
     */
    async assertWritable(actor: UploadActor, uploadId: string, purpose: "ask" | "part" | "end", now: Date = new Date()): Promise<Upload> {
        const row = await this.repository.findByUploadId(uploadId);
        if (row === null || row.user_id !== actor.userId) {
            throw new UploadError("NOT_FOUND", "Upload not found", 404);
        }
        if (row.status === "paused") throw new UploadError("PAUSED", "The upload is paused: resume it first", 423);
        if (row.status === "active" && row.expires_at.getTime() < now.getTime()) {
            await this.markExpired(row);
            throw new UploadError("EXPIRED", "The upload expired", 410);
        }
        // A client may ask where a finished upload is (its offset is its size)
        if (purpose === "ask" && row.status === "complete") return row;
        if (row.status !== "active") throw new UploadError("EXPIRED", `The upload is ${row.status}`, 410);
        // Every part is checked against the limit the plan has now (it may have been lowered since the upload began)
        if (purpose === "part" && row.size > await maxFileBytesOf(row.user_id)) {
            throw new UploadError("TOO_LARGE", "The file is larger than the limit of your plan", 413);
        }
        return row;
    }

    /** A part arrived: the new offset, and the expiry slides forward. */
    async recordProgress(uploadId: string, offset: number, now: Date = new Date()): Promise<void> {
        const row = await this.repository.findByUploadId(uploadId);
        if (row !== null) {
            await this.repository.advance(row.id, offset, this.expiryFrom(now));
        }
    }

    /**
     * The last byte arrived. With an announced checksum the file is read once and compared (a wrong
     * one deletes the file and ends the upload as canceled); without one the checksum is computed by a
     * job of the queue. Then the target makes what the client asked for (a document). Returns the row.
     */
    async finish(uploadId: string, deleteFile: (tusId: string) => Promise<void>, now: Date = new Date()): Promise<Upload> {
        const row = await this.repository.findByUploadId(uploadId);
        if (row === null) throw new UploadError("NOT_FOUND", "Upload not found", 404);

        if (row.checksum !== null) {
            const actual = await computeChecksum(row.storage_key);
            if (actual !== row.checksum) {
                await deleteFile(row.storage_key).catch(() => undefined);
                await this.repository.patch(row.id, { status: "canceled", error_message: "The checksum of the file does not match the one announced" });
                throw new UploadError("CHECKSUM_MISMATCH", "Checksum mismatch: the file was discarded", 460);
            }
        }

        const metadata = row.metadata ? JSON.parse(row.metadata) as Record<string, string> : {};
        const targetId = await uploadTarget(row.target)!(row, metadata);
        await this.repository.patch(row.id, {
            status: "complete", bytes_received: row.size, completed_at: now,
            target_id: targetId === null ? null : String(targetId),
        });
        if (row.checksum === null) {
            // Without an announced checksum nobody waits for the hash of a big file: a job computes it
            await jobQueue.enqueue(CHECKSUM_JOB, { uploadId: row.upload_id }, { idempotencyKey: `${CHECKSUM_JOB}:${row.upload_id}` });
        }
        return (await this.repository.findByUploadId(uploadId))!;
    }

    /** The job: computes and keeps the checksum of a finished upload. */
    async computeAndKeepChecksum(uploadId: string): Promise<void> {
        await withoutTenant("uploads: checksum job", async () => {
            const row = await this.repository.findByUploadId(uploadId);
            if (row !== null && row.status === "complete" && row.checksum === null) {
                await this.repository.patch(row.id, { checksum: await computeChecksum(row.storage_key) });
            }
        });
    }

    //*************************************** */
    //   What the user does with its uploads
    //*************************************** */

    async list(actor: UploadActor, status: UploadStatus | null, page: number, size: number): Promise<{ rows: Upload[]; total: number }> {
        return this.repository.list(actor.scope === "all" ? null : actor.userId, status, page, size);
    }

    /** An upload the actor may see (its own, or any of its organization with the scope "all"): its row id or the id tus gave it. */
    async get(actor: UploadActor, id: number | string): Promise<Upload> {
        const row = await this.repository.findByRef(id);
        if (row === null || (actor.scope !== "all" && row.user_id !== actor.userId)) {
            throw new UploadError("NOT_FOUND", "Upload not found", 404);
        }
        return row;
    }

    async pause(actor: UploadActor, id: number | string): Promise<Upload> {
        const row = await this.get(actor, id);
        if (!OPEN_STATES.includes(row.status)) throw new UploadError("INVALID_STATE", `A ${row.status} upload cannot be paused`, 409);
        await this.repository.patch(row.id, { status: "paused" });
        return { ...row, status: "paused" };
    }

    /** Back to active with a new expiry (an upload that was not paused but is still open is renewed too). */
    async resume(actor: UploadActor, id: number | string, now: Date = new Date()): Promise<Upload> {
        const row = await this.get(actor, id);
        if (!OPEN_STATES.includes(row.status)) throw new UploadError("INVALID_STATE", `A ${row.status} upload cannot be resumed`, 409);
        const expiresAt = this.expiryFrom(now);
        await this.repository.patch(row.id, { status: "active", expires_at: expiresAt });
        return { ...row, status: "active", expires_at: expiresAt };
    }

    /** Stops an unfinished upload and deletes its pieces. A finished upload is never deleted this way. */
    async cancel(actor: UploadActor, id: number | string, deleteFile: (tusId: string) => Promise<void>): Promise<Upload> {
        const row = await this.get(actor, id);
        if (row.status === "complete") throw new UploadError("INVALID_STATE", "A finished upload cannot be canceled: delete its document", 409);
        if (OPEN_STATES.includes(row.status)) {
            await deleteFile(row.storage_key).catch(() => undefined);
            await this.repository.patch(row.id, { status: "canceled" });
            return { ...row, status: "canceled" };
        }
        return row;
    }

    /** The client ended the upload with the DELETE of tus (the pieces are already gone). */
    async markCanceled(uploadId: string): Promise<void> {
        const row = await this.repository.findByUploadId(uploadId);
        if (row !== null && OPEN_STATES.includes(row.status)) {
            await this.repository.patch(row.id, { status: "canceled" });
        }
    }

    private async markExpired(row: Upload): Promise<void> {
        await this.repository.patch(row.id, { status: "expired" });
    }

    /**
     * The cleanup job: every unfinished upload (active or paused) whose time is over loses its pieces
     * and is marked "expired". A complete upload, and the file it made, are never touched.
     * Returns how many were expired.
     */
    async cleanupAbandoned(deleteFile: (tusId: string) => Promise<void>, now: Date = new Date(), batch: number = 200): Promise<number> {
        return withoutTenant("uploads: cleanup of abandoned uploads", async () => {
            let expired = 0;
            for (;;) {
                const rows = await this.repository.findOverdue(now, batch);
                for (const row of rows) {
                    await deleteFile(row.storage_key).catch(() => undefined);
                    await this.repository.patch(row.id, { status: "expired" });
                    expired++;
                }
                if (rows.length < batch) return expired;
            }
        });
    }
}

let applicationService: UploadService | null = null;

/** The upload service of the application (created on first use: importing this file never opens the database). */
export function uploadService(): UploadService {
    if (applicationService === null) applicationService = new UploadService();
    return applicationService;
}

