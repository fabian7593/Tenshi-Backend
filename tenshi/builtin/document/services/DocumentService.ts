import { FindManyOptions } from "typeorm";
import { config } from "@TenshiJS/index";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { Document } from "@TenshiJS/entity/Document";
import { RuleError } from "@TenshiJS/errors/RuleError";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import IGenericRepository from "@TenshiJS/generics/Repository/IGenericRepository";
import { isSuperAdminRole } from "@TenshiJS/generics/Validation/GenericValidation";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { contentTypeOf } from "@TenshiJS/services/FileStorage/IFileStorage";
import { getFileStorage } from "@TenshiJS/services/FileStorage/FileStorageFactory";
import { SendFileOptions } from "@TenshiJS/uploads/RangeResponse";
import { createSignedDownload, verifySignedDownload } from "@TenshiJS/uploads/SignedDownloads";
import { setNameDocument } from "@TenshiJS/utils/FileUtils";
import { getFile, uploadFile } from "@TenshiJS/utils/fileStorageUtils";

/*
    The rules of the documents (DocumentController only reads the request and answers): the file goes
    to the storage of FILE_STORAGE.PROVIDER (a local folder by default, or S3) and its data to the
    documents table.

     - local storage: the files are outside any public folder; GET /document/file?id= streams them
       after checking the JWT, the role (DOCUMENT GET_BY_ID) and the owner (CUSTOMER: its own only).
       The url of a document is that route.
     - S3: public documents keep their public URL; private ones get a signed URL that expires
       (FILE_STORAGE.AWS.MINUTES_LIMIT_PRIVATE_FILE), and GET /document/file?id= redirects to it.

    A refusal is a DocumentRuleError; DOCUMENT_RULES (utils/DocumentErrorRules.ts) gives its answer.
*/

export type DocumentRuleCode =
    | "file_required"       // the form has no file
    | "not_found"           // no document with that id or code inside the scope of the route
    | "signed_url_expired"  // the signed address is too old
    | "signed_url_invalid"; // the signed address was not made by this server

export class DocumentRuleError extends RuleError<DocumentRuleCode> {}

/** The form of POST /document/add and PUT /document/edit: the file and the JSON text of its fields. */
export interface DocumentForm {
    file: Express.Multer.File | undefined;
    /** The "fields" of the form: the data of the document as a JSON text */
    fields: unknown;
    /** Reads the document from the parsed fields (the DTO of the route) */
    toDocument: (fields: any) => Document;
}

/** Where a route looks for a document: its logical delete and its filters (the owner scope of the role). */
export interface DocumentScope {
    logicalDelete: boolean;
    filters: FindManyOptions | null;
}

/** How the file of a document is answered: a redirect to a temporary address, or streamed by the app. */
export type DocumentFile = { redirectTo: string } | { send: SendFileOptions };

/** The route that serves a document through the app. */
function downloadUrl(id: number): string {
    return `${String(config.COMPANY.BACKEND_HOST ?? "").replace(/\/+$/, "")}/document/file?id=${id}`;
}

/** The type of the file of a document by its extension (the key of a resumable upload has none), or undefined to let the storage say. */
function contentTypeOfDocument(document: Document): string | undefined {
    return document.extension ? contentTypeOf(`file.${document.extension}`) : undefined;
}

/** The name a browser proposes when it saves the file of a document. */
function downloadNameOf(document: Document): string {
    const safeName = String(document.code || document.id).replace(/[^A-Za-z0-9._-]+/g, "_");
    const extension = String(document.extension ?? "").replace(/[^A-Za-z0-9]+/g, "");
    return `${safeName}${extension ? "." + extension : ""}`;
}

/** The url of a document that is served through the app (local storage, private S3 files). */
function withUrl(document: Document): Document {
    if (document && !document.url) {
        document.url = downloadUrl(document.id);
    }
    return document;
}

export class DocumentService {

    constructor(private readonly documents: IGenericRepository = new GenericRepository(Document)) {}

    /** The file of [form], or DocumentRuleError when the form has none. */
    private fileOf(form: DocumentForm): Express.Multer.File {
        if (!form.file) {
            throw new DocumentRuleError("file_required", "The form needs a file");
        }
        return form.file;
    }

    /** The document of the fields of [form] (a JSON text; none = an empty object). */
    private documentOf(form: DocumentForm): Document {
        return form.toDocument(JSON.parse((form.fields as string) ?? "{}"));
    }

    /** Saves the uploaded file and fills its key and url in the document. */
    private async storeFile(file: Express.Multer.File, documentBody: Document): Promise<Document> {
        documentBody = setNameDocument(file, documentBody);
        const stored = await uploadFile(file, documentBody.file_name!, documentBody.is_public);
        documentBody.file_name = stored.key;
        documentBody.url = stored.publicUrl;
        return documentBody;
    }

    /** The document [id] inside [scope], or DocumentRuleError not_found. */
    private async existing(id: number | string, scope: DocumentScope): Promise<Document> {
        const document: Document | null | undefined = await this.documents.findById(id, scope.logicalDelete, scope.filters);
        if (document === null || document === undefined) {
            throw new DocumentRuleError("not_found", "The document does not exist");
        }
        return document;
    }

    /**
     * POST /document/add: saves the file and the document. The owner is the user of the token; only
     * the super admin can upload for another user (user_id in the fields).
     */
    async create(form: DocumentForm, owner: JWTObject | null): Promise<Document> {
        const file = this.fileOf(form);
        let documentBody = this.documentOf(form);
        if (owner && (!isSuperAdminRole(owner.role) || documentBody.user_id === undefined || documentBody.user_id === null)) {
            documentBody.user_id = String(owner.id);
        }
        documentBody = await this.storeFile(file, documentBody);
        return withUrl(await this.documents.add(documentBody));
    }

    /**
     * PUT /document/edit?id=: a new file and data for the document [id] (it must exist inside [scope]
     * before a file is saved). The owner never changes through the form.
     */
    async replace(id: number | string, form: DocumentForm, scope: DocumentScope): Promise<Document> {
        const file = this.fileOf(form);
        const existing = await this.existing(id, scope);
        let documentBody = this.documentOf(form);
        documentBody.user_id = existing.user_id;
        documentBody = await this.storeFile(file, documentBody);

        const updated = await this.documents.update(id, documentBody, scope.logicalDelete, scope.filters);
        if (updated === null || updated === undefined) {
            throw new DocumentRuleError("not_found", "The document does not exist");
        }
        return withUrl(updated);
    }

    /** GET /document/get_by_code?code=: the document; a private one gets an address that checks who asks. */
    async byCode(code: string, scope: DocumentScope): Promise<Document> {
        const document: Document | null | undefined = await this.documents.findByCode(code, scope.logicalDelete, scope.filters);
        if (document === null || document === undefined) {
            throw new DocumentRuleError("not_found", "The document does not exist");
        }
        if (document.is_public == false) {
            // S3: a signed URL that expires; local: the route that checks the JWT
            document.url = await getFile(document.file_name) ?? downloadUrl(document.id);
        }
        return withUrl(document);
    }

    /**
     * GET /document/file?id=: how to answer the file of the document [id]. S3 redirects to a signed
     * URL; local storage and a ranged request (a player, a download manager that continues) are
     * streamed by the app.
     */
    async fileToSend(id: number | string, scope: DocumentScope, ranged: boolean): Promise<DocumentFile> {
        const document = await this.existing(id, scope);
        const storage = getFileStorage();
        const temporaryUrl = ranged ? null : await storage.getTemporaryUrl(document.file_name);
        if (temporaryUrl) {
            return { redirectTo: temporaryUrl };
        }
        return { send: { storage, key: document.file_name, downloadName: downloadNameOf(document), contentType: contentTypeOfDocument(document) } };
    }

    /**
     * GET /document/signed_url?id=: an address that downloads the file for UPLOADS.SIGNED_URL_MINUTES
     * without a JWT. S3: a presigned URL; local: an HMAC address of this server.
     */
    async signedLink(id: number | string, scope: DocumentScope): Promise<{ url: string; expires_at: string }> {
        const document = await this.existing(id, scope);
        const minutes = ConfigManager.getInstance().getConfig().UPLOADS.SIGNED_URL_MINUTES;
        let url = await getFileStorage().getTemporaryUrl(document.file_name, minutes);
        let expiresAt = new Date(Date.now() + minutes * 60_000);
        if (url === null) {
            const signed = createSignedDownload(document.id, minutes);
            url = `${String(config.COMPANY.BACKEND_HOST ?? "").replace(/\/+$/, "")}/document/signed/${signed.token}`;
            expiresAt = signed.expiresAt;
        }
        return { url, expires_at: expiresAt.toISOString() };
    }

    /** GET /document/signed/:token (no JWT): the file of a signed address while it lasts. */
    async signedFile(token: string): Promise<SendFileOptions> {
        const checked = verifySignedDownload(token);
        if (!checked.ok) {
            throw checked.problem === "expired"
                ? new DocumentRuleError("signed_url_expired", "The signed address expired")
                : new DocumentRuleError("signed_url_invalid", "The signed address is not valid");
        }
        const document: Document | null | undefined = await this.documents.findById(checked.download.documentId, true, {});
        if (document === null || document === undefined) {
            throw new DocumentRuleError("not_found", "The document does not exist");
        }
        return { storage: getFileStorage(), key: document.file_name, downloadName: downloadNameOf(document), contentType: contentTypeOfDocument(document) };
    }
}
