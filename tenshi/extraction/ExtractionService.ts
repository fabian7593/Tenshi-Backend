import ConfigManager from "tenshi/config/ConfigManager";
import { TextExtraction } from "tenshi/entity/TextExtraction";
import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { jobQueue } from "tenshi/queue/JobQueue";
import { PermanentJobError } from "tenshi/queue/JobErrors";
import { OwnedTaskRepository } from "tenshi/uploads/OwnedTaskRepository";
import { UploadRepository } from "tenshi/uploads/UploadRepository";
import { uploadOwnerOf } from "tenshi/uploads/UploadSettings";
import { ExtractionError, extractKindOf, extractText } from "tenshi/extraction/TextExtractor";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    Text extraction as a job of the queue: POST /extractions makes a row of text_extractions
    and a job; the job reads the PDF or DOCX of the storage, keeps its text (cut at UPLOADS.EXTRACT_MAX_CHARS)
    and the row says "completed", or "failed" with a clear reason (a missing library, a file too large,
    a damaged file). The text is then ready for the RAG: POST /rag/documents { extraction_id } (module rag)
    indexes it by the queue.
*/

export const TEXT_EXTRACT_JOB = "tenshi:text-extract";

/** A refusal with the words of the API. */
export class ExtractionRequestError extends RuleError<"NOT_FOUND" | "SOURCE_NOT_READY" | "UNSUPPORTED"> {}

export class ExtractionService {
    constructor(private readonly repository: OwnedTaskRepository<TextExtraction> = new OwnedTaskRepository<TextExtraction>(TextExtraction),
                private readonly uploads: UploadRepository = new UploadRepository()) {}

    /** Queues the extraction of the text of a finished upload of the user (a .pdf or .docx; its row id, or the id tus gave it: 3.1.17). */
    async create(userId: string, uploadId: number | string): Promise<TextExtraction> {
        const upload = await this.uploads.findByRef(uploadId);
        if (upload === null || upload.user_id !== userId) throw new ExtractionRequestError("NOT_FOUND", "Upload not found");
        if (upload.status !== "complete") throw new ExtractionRequestError("SOURCE_NOT_READY", "The upload is not finished");
        const kind = extractKindOf(upload.file_name);
        if (kind === null) throw new ExtractionRequestError("UNSUPPORTED", "Only .pdf and .docx files are supported");

        const owner = uploadOwnerOf(userId);
        const row = await this.repository.create({
            owner_id: owner.ownerId, tenant_id: owner.tenantId, user_id: userId, source_key: upload.storage_key,
            source_name: upload.file_name, kind, status: "queued",
        });
        await jobQueue.enqueue(TEXT_EXTRACT_JOB, { extractionId: row.id, tenantId: owner.tenantId }, { idempotencyKey: `${TEXT_EXTRACT_JOB}:${row.id}` });
        return row;
    }

    async get(userId: string, scope: "own" | "all", id: number): Promise<TextExtraction> {
        const row = await this.repository.findVisible(id, scope === "all" ? null : userId);
        if (row === null) throw new ExtractionRequestError("NOT_FOUND", "Extraction not found");
        return row;
    }

    list(userId: string, scope: "own" | "all", page: number, size: number) {
        return this.repository.list(scope === "all" ? null : userId, page, size);
    }

    /** The job. A file that cannot be read ends the row as failed (the job itself succeeds: a retry would fail the same). */
    async run(extractionId: number, tenantId: string | null): Promise<void> {
        const row = await withoutTenant("text extraction job: read the extraction", () => this.repository.findForJob(extractionId));
        if (row === null) throw new PermanentJobError(`The extraction ${extractionId} does not exist`);
        if (row.status === "completed" || row.status === "failed") return;

        await runWithTenant(tenantId, async () => {
            await this.repository.patch(row.id, { status: "running" });
            try {
                const config = ConfigManager.getInstance().getConfig().UPLOADS;
                const storage = getFileStorage();
                const info = await storage.stat(row.source_key);
                if (info === null) throw new ExtractionError("UNREADABLE", "The file is not in the storage");
                if (info.size > config.EXTRACT_MAX_MB * 1024 * 1024) {
                    throw new ExtractionError("TOO_LARGE", `The file is larger than ${config.EXTRACT_MAX_MB} MB, the limit to extract its text`);
                }
                const file = await storage.read(row.source_key);
                const chunks: Buffer[] = [];
                for await (const chunk of file!.stream) chunks.push(chunk as Buffer);

                const { text, pages } = await extractText(Buffer.concat(chunks), row.kind as "pdf" | "docx");
                const cut = text.length > config.EXTRACT_MAX_CHARS;
                const kept = cut ? text.slice(0, config.EXTRACT_MAX_CHARS) : text;
                await this.repository.patch(row.id, { status: "completed", text: kept, char_count: kept.length, page_count: pages, truncated: cut });
            } catch (error: any) {
                const message = error instanceof ExtractionError ? error.message : "The text could not be extracted";
                await this.repository.patch(row.id, { status: "failed", error_message: message.slice(0, 300) });
            }
        });
    }
}

let applicationService: ExtractionService | null = null;

export function extractionService(): ExtractionService {
    if (applicationService === null) applicationService = new ExtractionService();
    return applicationService;
}

/** Registers the job of the extractions in the queue (module uploads). */
export function registerExtractionJob(queue: Pick<typeof jobQueue, "register">): void {
    queue.register(TEXT_EXTRACT_JOB, async (payload: { extractionId: number; tenantId: string | null }) => {
        await extractionService().run(payload.extractionId, payload.tenantId ?? null);
    }, { queue: "files" });
}
