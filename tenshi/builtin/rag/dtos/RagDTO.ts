import { AIConfig } from "@TenshiJS/config/ConfigManager";
import { FieldError, FieldErrorCode, FieldErrorParams, fieldError } from "@TenshiJS/errors/FieldErrors";
import { RagDocument, RagDocumentStatus } from "@TenshiJS/entity/RagDocument";
import { RagDocumentVersion } from "@TenshiJS/entity/RagDocumentVersion";
import type { RagTextView } from "@TenshiJS/ai/rag/RagFiles";
import { RagHit } from "@TenshiJS/ai/rag/RagTypes";
import { RagAnswer } from "@TenshiJS/ai/rag/RagService";
import { usageToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";

/*
    Reads and checks the bodies of the routes of the RAG, and writes their answers. Only the listed
    fields are read, each one with its type and size; a problem throws RagRequestError (answered 400).
*/

/** A body that cannot be used (the message says why). */
export class RagRequestError extends Error {
    /** The stable code of the field (data.errors); the message is English, for developers */
    readonly fieldErrors: FieldError[];

    constructor(message: string, field?: string, code: FieldErrorCode = "invalid", params?: FieldErrorParams) {
        super(message);
        this.name = "RagRequestError";
        this.fieldErrors = field === undefined ? [] : [fieldError(field, code, params)];
    }
}

export const RAG_DOCUMENT_STATES: ReadonlyArray<RagDocumentStatus> = ["queued", "indexing", "indexed", "failed"];

/** The most chunks one search or question may ask for. */
export const MAX_K = 20;

/** POST /rag/documents: a text, or a finished text extraction. */
export interface DocumentInput {
    collection: string;
    title: string | null;
    source: string | null;
    text: string | null;
    extractionId: number | null;
}

export interface QueryInput {
    text: string;
    collection: string;
    k: number | null;
}

/** A required text of at most [maxChars] characters (trimmed). */
function requiredText(body: any, field: string, maxChars: number): string {
    const value = body?.[field];
    if (typeof value !== "string" || value.trim() === "") throw new RagRequestError(`"${field}" is required and must be a text`, field, value === undefined || value === null || (typeof value === "string" && value.trim() === "") ? "required" : "invalid");
    if (value.length > maxChars) throw new RagRequestError(`"${field}" is longer than ${maxChars} characters`, field, "too_long", { max: maxChars });
    return value.trim();
}

/** An optional text (null when missing), at most [maxChars] characters. */
function optionalText(body: any, field: string, maxChars: number): string | null {
    const value = body?.[field];
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string") throw new RagRequestError(`"${field}" must be a text`, field, "invalid");
    if (value.length > maxChars) throw new RagRequestError(`"${field}" is longer than ${maxChars} characters`, field, "too_long", { max: maxChars });
    return value.trim();
}

/** An optional whole number between [min] and [max] (null when missing). */
function optionalInteger(body: any, field: string, min: number, max: number): number | null {
    const value = body?.[field];
    if (value === undefined || value === null || value === "") return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
        throw new RagRequestError(`"${field}" must be an integer between ${min} and ${max}`, field, "out_of_range", { min, max });
    }
    return number;
}

/** A collection name: letters, digits, "-", "_" and "." (it groups documents, never a path). */
export function collectionOf(value: unknown): string {
    const collection = optionalText({ collection: value }, "collection", 100) ?? "default";
    if (!/^[A-Za-z0-9._-]+$/.test(collection)) {
        throw new RagRequestError(`"collection" may only have letters, digits, ".", "-" and "_"`, "collection", "format");
    }
    return collection;
}

export function readDocumentInput(body: any, ai: AIConfig): DocumentInput {
    const extractionId = optionalInteger(body, "extraction_id", 1, 2_147_483_647);
    const common = { collection: collectionOf(body?.collection), title: optionalText(body, "title", 250) };
    if (extractionId !== null) {
        if (body?.text !== undefined) throw new RagRequestError(`send "text" or "extraction_id", not both`, "text", "invalid");
        return { ...common, extractionId, source: null, text: null };
    }
    return { ...common, extractionId: null, source: requiredText(body, "source", 350), text: requiredText(body, "text", ai.LIMITS.MAX_DOCUMENT_CHARS) };
}

/** POST /rag/search { query } and POST /rag/ask { question }: the text of [field]. */
export function readQueryInput(body: any, field: "query" | "question", ai: AIConfig): QueryInput {
    return {
        text: requiredText(body, field, ai.LIMITS.MAX_INPUT_CHARS),
        collection: collectionOf(body?.collection),
        k: optionalInteger(body, "k", 1, MAX_K),
    };
}

/** PATCH /rag/documents/:id { shared_with_clients }: whether an agency shares the document with its client workspaces. */
export function readShareInput(body: any): boolean {
    const value = body?.shared_with_clients;
    if (typeof value !== "boolean") {
        throw new RagRequestError('"shared_with_clients" is required and must be true or false', "shared_with_clients",
            value === undefined || value === null ? "required" : "invalid");
    }
    return value;
}

/**
 * A document. 3.1.8: uploaded_by is who added its current version, shared_with_clients whether its agency shares it, and
 * from_agency marks a source the agency shares with this client workspace (read only; who added it is not shown).
 * 3.1.17: uploaded_by_name, the name of who added it, when [names] has it (the lists and one source).
 */
export function documentToResponse(document: RagDocument & { fromAgency?: boolean }, names: Map<string, string> | null = null) {
    const fromAgency = document.fromAgency === true;
    return {
        id: document.id,
        collection: document.collection,
        source: document.source,
        title: document.title,
        status: document.status,
        revision: document.revision,
        uploaded_by: fromAgency ? null : document.user_id,
        uploaded_by_name: fromAgency || document.user_id === null ? null : names?.get(document.user_id) ?? null,
        shared_with_clients: document.shared_with_clients === true,
        from_agency: fromAgency,
        char_count: document.char_count,
        chunk_count: document.chunk_count,
        error_message: document.error_message,
        extraction_id: document.extraction_id,
        indexed_date: document.indexed_date,
        created_date: document.created_date,
        updated_date: document.updated_date,
    };
}

/** 3.1.27: what the AI reads of a source or an attachment; cut: only its first characters; can_download: whether this person may take the file. */
export function textViewToResponse(document: RagDocument, view: RagTextView, canDownload: boolean) {
    return { id: document.id, source: document.source, title: document.title, kind: view.kind, text: view.text, cut: view.cut,
             char_count: document.char_count, can_download: canDownload };
}

/** A version of a source: who added it (hidden for a source of the agency) and when. */
export function versionToResponse(version: RagDocumentVersion, fromAgency: boolean) {
    return {
        revision: version.revision,
        title: version.title,
        char_count: version.char_count,
        uploaded_by: fromAgency ? null : version.uploaded_by,
        created_date: version.created_date,
    };
}

export function hitToResponse(hit: RagHit, index: number) {
    return {
        from_agency: hit.fromAgency === true,
        n: index + 1,
        document_id: hit.documentId,
        source: hit.source,
        title: hit.title,
        chunk_index: hit.chunkIndex,
        content: hit.content,
        score: hit.score,
        matched_by: hit.matchedBy,
    };
}

export function answerToResponse(answer: RagAnswer) {
    return {
        answer: answer.answer,
        grounded: answer.grounded,
        citations: answer.citations.map(citation => ({
            n: citation.n, document_id: citation.documentId, source: citation.source, title: citation.title,
            chunk_index: citation.chunkIndex, excerpt: citation.excerpt, from_agency: citation.fromAgency === true,
        })),
        sources: answer.hits.map((hit, index) => ({ n: index + 1, document_id: hit.documentId, source: hit.source, chunk_index: hit.chunkIndex, score: hit.score,
                                                    from_agency: hit.fromAgency === true })),
        mode: answer.mode,
        usage: usageToResponse(answer.usage),
        model: answer.model,
        provider: answer.provider,
    };
}
