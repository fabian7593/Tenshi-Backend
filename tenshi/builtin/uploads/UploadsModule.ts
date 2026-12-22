import ConfigManager from "@TenshiJS/config/ConfigManager";
import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Upload } from "@TenshiJS/entity/Upload";
import { DataImport } from "@TenshiJS/entity/DataImport";
import { TextExtraction } from "@TenshiJS/entity/TextExtraction";
import { MAX_FILE_MB_METRIC } from "@TenshiJS/uploads/UploadSettings";
import { DEFAULT_UPLOAD_TARGET, registerUploadTarget } from "@TenshiJS/uploads/UploadTargets";
import { CHECKSUM_JOB, uploadService } from "@TenshiJS/uploads/UploadService";
import { deleteTusFile } from "@TenshiJS/uploads/TusServer";
import { registerImportJob } from "@TenshiJS/imports/ImportService";
import { registerExtractionJob } from "@TenshiJS/extraction/ExtractionService";
import UploadRoutes, { UPLOAD_MODULE, UPLOAD_STORAGE_PERMISSION } from "@TenshiJS/builtin/uploads/routers/UploadRoutes";
import { registerImportTaskKind } from "@TenshiJS/imports/ImportTask";
import { createDocumentFromUpload } from "@TenshiJS/builtin/uploads/targets/DocumentTarget";
import { uploadPrivacyHandler } from "@TenshiJS/builtin/uploads/privacy/UploadPrivacy";

/**
 * Module uploads: large files. Resumable uploads in parts with the tus protocol (inside
 * Tenshi, to the local folder or to S3), the table uploads with the progress of each one, the largest
 * file of each plan (plan limit "uploads.max_file_mb"), checksums, the cleanup of abandoned uploads,
 * CSV imports with progress and the text of PDF and DOCX files for the RAG. A finished upload becomes
 * a document (the module document) unless the client names another target (registerUploadTarget).
 * Off: the routes answer 404 and the data stays; the files stay in the storage.
 */
export const uploadsModule = defineModule({
    name: "uploads",
    version: "2.0.0",
    description: "Large files: resumable uploads, downloads with Range, CSV imports and text extraction",
    enabledByDefault: true,
    dependsOn: ["document", "queue"],
    disabledMessage: ConstMessagesJson.UPLOADS_DISABLED,
    routes: () => [new UploadRoutes()],
    entities: [Upload, DataImport, TextExtraction],
    // Multi-tenant: the rows belong to the organization (the documents they make are of the user)
    // owner_id is the owner of the quota (the user, the organization in multi mode): it follows the organization
    tenantEntities: [
        { entity: Upload, ownedBy: { userColumn: "user_id", billingColumn: "owner_id" } },
        { entity: DataImport, ownedBy: { userColumn: "user_id", billingColumn: "owner_id" } },
        { entity: TextExtraction, ownedBy: { userColumn: "user_id", billingColumn: "owner_id" } },
    ],
    migrations: [coreModuleMigrationsDir("uploads")],
    jobs: [
        // The unfinished uploads whose time is over lose their pieces (never a finished one)
        { name: "tenshi:uploads-cleanup", cron: "*/15 * * * *", handler: () => uploadService().cleanupAbandoned(deleteTusFile) },
    ],
    queueHandlers: (queue) => {
        registerImportJob(queue);
        registerExtractionJob(queue);
        queue.register(CHECKSUM_JOB, async (payload: { uploadId: string }) => uploadService().computeAndKeepChecksum(payload.uploadId), { queue: "files" });
    },
    onLoad: () => {
        registerUploadTarget(DEFAULT_UPLOAD_TARGET, createDocumentFromUpload);
        // An import is a task of the person who starts it (My tasks), with what it really gave
        registerImportTaskKind();
    },
    privacy: [uploadPrivacyHandler],
    planLimits: [{ metric: MAX_FILE_MB_METRIC, group: "files", whenEmpty: "default", defaultValue: () => ConfigManager.getInstance().getConfig().UPLOADS.DEFAULT_MAX_FILE_MB }],
    permissions: [
        // The clients upload their own files (scope "own")
        { module: UPLOAD_MODULE, actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Upload large files and follow, pause, resume or cancel them", grantTo: ["admin", "client"] },
        // Phase 4: the storage of the whole platform and its limits (Operations, Files of the super admin)
        { key: UPLOAD_STORAGE_PERMISSION, description: "See the storage in use of the whole platform and the limits of the files", scope: "platform" },
    ],
    auditedActions: ["upload.paused", "upload.resumed", "upload.canceled"],
});
