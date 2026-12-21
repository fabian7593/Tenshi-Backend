import { createHash } from "crypto";
import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { AIClient, AICallContext } from "tenshi/ai/AIClient";
import { getAIClient } from "tenshi/ai/AI";
import { AIUsage, emptyUsage } from "tenshi/ai/AITypes";
import { chunkText } from "tenshi/ai/rag/TextChunker";
import { extractCitations, GROUNDED_ANSWER_PROMPT, groundedQuestion } from "tenshi/ai/rag/GroundedPrompt";
import { prompts } from "tenshi/ai/prompts/PromptRegistry";
import { RagHit, RagScope, RagSearchMode, scopeKeyOf } from "tenshi/ai/rag/RagTypes";
import { hasTheWords, keywordTerms, reciprocalRankFusion } from "tenshi/ai/rag/Retrieval";
import { RAG_CHUNK_SOURCE, RagChunkRepository, RagDocumentRepository, RagDocumentVersionRepository } from "tenshi/ai/rag/RagRepository";
import { defaultUploaderOf, documentKeyOf, ORGANIZATION_SPACE_PREFIX } from "tenshi/ai/rag/RagSpace";
import { isSupportedLanguage } from "tenshi/i18n/Languages";
import { translate } from "tenshi/i18n/Texts";
import { RagDocument } from "tenshi/entity/RagDocument";
import { RagDocumentVersion } from "tenshi/entity/RagDocumentVersion";
import { TextExtraction } from "tenshi/entity/TextExtraction";
import { activeEmbedder, isEmbeddingsActive } from "tenshi/embeddings/EmbedderFactory";
import { IEmbedder } from "tenshi/embeddings/EmbeddingTypes";
import { EmbeddingVectorRepository } from "tenshi/embeddings/EmbeddingVectorRepository";
import { OwnedTaskRepository } from "tenshi/uploads/OwnedTaskRepository";
import { isModuleActive, isModuleLoaded } from "tenshi/modules/ModuleRegistry";
import { withTransaction } from "tenshi/persistance/Transaction";
import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { jobQueue, JobContext, JobQueue } from "tenshi/queue/JobQueue";
import { errorText, isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { agencyEnabled, ownedByAgency, parentOf } from "tenshi/tenancy/AgencyAccess";
import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    Retrieval-augmented generation (module rag):

      ingest POST a text (or a finished text extraction of) -> rag_documents, and a job of
               the queue (rag.ingest). The job splits it (TextChunker), embeds the chunks when the
               module embeddings is on, and replaces the old chunks and vectors in one transaction.
               The same text again does nothing; a new text for the same source is a new revision.
      search   keywords alone (the FULLTEXT index of the chunks), or keywords + vectors merged with
               Reciprocal Rank Fusion (AI.RAG.RRF_K) when the module embeddings is on.
      ask      search -> grounded prompt with numbered sources -> answer -> the code keeps only the
               citations [n] that exist; the answer is "grounded" only when it cites one. When nothing
               is found the model is not called at all: no cost, and no invented answer. Only this
               step needs the module ai (the module rag depends on the queue alone). The
               instructions are the prompt "rag.answer" of the registry, every source goes fenced as
               data, and an answer without a citation becomes "I could not confirm that" (AI.RAG.REQUIRE_CITATIONS).

    Every row belongs to the scope (space + collection) and, multi-tenant, to the organization of the
    request: a search never reaches the chunks of another one. 3.1.8: the space is the owner of the wallet
    (RagSpace.ts); each new text of a source is a version (who and when); a client workspace an agency still
    owns also reads, read only, the sources the agency shares with its clients (the only reach out of the
    organization of the request, made inside the organization of the agency and only for shared documents).
*/

export const RAG_INGEST_JOB = "rag.ingest";

/** What the service answers by itself, in the language of the call: nothing was found, or the answer cites no source. */
function ownAnswer(which: "rag.nothingFound" | "rag.unconfirmed", language: string | null | undefined): string {
    return translate(isSupportedLanguage(language) ? language : "en", "ai", which);
}

/** Candidates each half of a hybrid search reads per wanted hit (the fusion keeps the best). */
const CANDIDATES_PER_HIT = 4;
const MAX_CANDIDATES = 100;
/** Search terms of a question. */
const MAX_TERMS = 16;
/** Characters of a chunk shown in a citation. */
const EXCERPT_CHARS = 200;

/** A refusal with the words of the API (the routes map the code to a status). */
export class RagError extends RuleError<"NOT_FOUND" | "NOT_READY" | "UNAVAILABLE" | "FORBIDDEN" | "NOT_AGENCY" | "LIMIT_REACHED"> {}

export interface IngestInput {
    scope: RagScope;
    source: string;
    text: string;
    title?: string | null;
    /** Who adds this version (default: the person of a personal space, else nobody) */
    uploadedBy?: string | null;
    /** The text extraction it came from (set by ingestExtraction) */
    extractionId?: number | null;
    /**
     * 3.1.9: refuses the change when the plan has no room for it (the limits of the sources, RagLimits.ts). It runs
     * inside the transaction, once the document of the key is known; the attachments of a conversation do not pass it.
     */
    checkRoom?: (change: { newDocument: boolean; chars: number }) => Promise<void>;
}

export interface IngestResult {
    document: RagDocument;
    /** false when the document already had this text (nothing was queued) */
    changed: boolean;
}

export interface RagCitation {
    /** The number used in the answer ([1] -> 1) */
    n: number;
    documentId: number;
    source: string;
    title: string | null;
    chunkIndex: number;
    /** The beginning of the cited chunk */
    excerpt: string;
    /** 3.1.8: a source the agency shares with this client workspace */
    fromAgency?: boolean;
    /** 3.1.9: an attachment of the conversation */
    attachment?: boolean;
}

/** 3.1.9: one place a search reads: a scope of the request, the sources an agency shares, or the attachments of a conversation. */
export interface RagSearchPart {
    scope: RagScope;
    /** The agency that shares the sources of this part (they are read in the agency, only the shared ones) */
    agencyId?: string | null;
    /** The attachments of a conversation */
    attachment?: boolean;
}

export interface RagSearchResult {
    hits: RagHit[];
    mode: RagSearchMode;
}

export interface RagAnswer {
    answer: string;
    citations: RagCitation[];
    /** true when the answer cites at least one of the sources it was given */
    grounded: boolean;
    /** The chunks given to the model */
    hits: RagHit[];
    mode: RagSearchMode;
    usage: AIUsage;
    model: string;
    provider: string;
}

/** The payload of the job rag.ingest. */
export interface IngestPayload {
    documentId: number;
    revision: number;
    tenantId: string | null;
}

/** The citation [n] of an answer, for the chunk [hit]. */
export function citationOf(n: number, hit: RagHit): RagCitation {
    return { n, documentId: hit.documentId, source: hit.source, title: hit.title, chunkIndex: hit.chunkIndex,
             excerpt: hit.content.slice(0, EXCERPT_CHARS), fromAgency: hit.fromAgency === true, attachment: hit.attachment === true };
}

/** The sha256 of a text (hex). */
function sha256(text: string): string {
    return createHash("sha256").update(text).digest("hex");
}

export class RagService {
    constructor(private readonly documents: RagDocumentRepository = new RagDocumentRepository(),
                private readonly chunks: RagChunkRepository = new RagChunkRepository(),
                private readonly vectors: EmbeddingVectorRepository = new EmbeddingVectorRepository(),
                private readonly queue: Pick<JobQueue, "enqueue"> = jobQueue,
                private readonly chatClient: () => AIClient = () => getAIClient("default"),
                private readonly versions: RagDocumentVersionRepository = new RagDocumentVersionRepository()) {}

    private settings() {
        return ConfigManager.getInstance().getConfig().AI.RAG;
    }

    //*************************************** */
    //   Ingest
    //*************************************** */

    /**
     * Keeps the document of [input.source] in its scope and queues its indexing. The same text again
     * answers the document as it is (changed = false).
     */
    async ingest(input: IngestInput): Promise<IngestResult> {
        if (input.scope.space.trim() === "") throw new RagError("NOT_FOUND", "A document needs a space");
        try {
            return await this.storeAndQueue(input);
        } catch (error) {
            // Two requests created the same new document at the same time: the second one reads it
            if (!isDuplicateKeyError(error)) throw error;
            return await this.storeAndQueue(input);
        }
    }

    private storeAndQueue(input: IngestInput): Promise<IngestResult> {
        return withTransaction(async (manager) => {
            const tenantId = this.documents.tenantWhere()?.tenant_id ?? null;
            const key = documentKeyOf(tenantId, input.scope.space, input.scope.collection, input.source);
            const hash = sha256(input.text);
            const existing = await this.documents.lockByKey(key);
            if (existing !== null && !existing.is_deleted && existing.content_hash === hash && existing.status !== "failed") {
                return { document: existing, changed: false };
            }

            const alive = existing !== null && !existing.is_deleted;
            if (input.checkRoom) await input.checkRoom({ newDocument: !alive, chars: input.text.length - (alive ? existing!.char_count : 0) });
            const uploadedBy = input.uploadedBy === undefined ? defaultUploaderOf(input.scope.space) : input.uploadedBy;
            const document = existing ?? Object.assign(new RagDocument(), {
                document_key: key, space: input.scope.space, collection: input.scope.collection, source: input.source, revision: 0,
                shared_with_clients: false,
            });
            Object.assign(document, {
                title: input.title ?? null, content: input.text, content_hash: hash, char_count: input.text.length, user_id: uploadedBy,
                revision: document.revision + 1, status: "queued", error_message: null, extraction_id: input.extractionId ?? null,
                is_deleted: false,
            });
            const saved = await this.documents.store(document);
            // 3.1.8: who added this version and when (the text is only kept for the current one)
            await this.versions.add({ document_id: saved.id, revision: saved.revision, title: saved.title, content_hash: hash,
                                      char_count: saved.char_count, uploaded_by: uploadedBy });
            await this.queue.enqueue(RAG_INGEST_JOB, { documentId: saved.id, revision: saved.revision, tenantId } as IngestPayload,
                { idempotencyKey: `${RAG_INGEST_JOB}:${saved.id}:${saved.revision}`, queue: "rag", manager });
            return { document: saved, changed: true };
        });
    }

    /** Ingests the text of a finished extraction of [userId] (module uploads), as a version added by [userId]. */
    async ingestExtraction(scope: RagScope, userId: string, extractionId: number, title: string | null = null,
                           checkRoom?: IngestInput["checkRoom"]): Promise<IngestResult> {
        if (!isModuleActive("uploads")) {
            throw new RagError("UNAVAILABLE", "The text extractions need the module uploads (MODULES.uploads)");
        }
        const extraction = await new OwnedTaskRepository<TextExtraction>(TextExtraction).findVisible(extractionId, userId);
        if (extraction === null) throw new RagError("NOT_FOUND", "Extraction not found");
        if (extraction.status !== "completed" || !extraction.text) {
            throw new RagError("NOT_READY", "The text is not extracted yet");
        }
        return this.ingest({ scope, source: extraction.source_name, text: extraction.text, title, extractionId: extraction.id, uploadedBy: userId, checkRoom });
    }

    /** The job rag.ingest: splits, embeds and stores the chunks of one revision (an older revision does nothing). */
    async runIngest(payload: IngestPayload, context: Pick<JobContext, "isLastAttempt"> | null = null): Promise<void> {
        const work = () => this.indexDocument(payload, context);
        await (payload.tenantId === null ? withoutTenant("rag: index a document of no organization", work) : runWithTenant(payload.tenantId, work));
    }

    private async indexDocument(payload: IngestPayload, context: Pick<JobContext, "isLastAttempt"> | null): Promise<void> {
        const document = await this.documents.findForJob(payload.documentId);
        if (document === null || document.is_deleted || document.revision !== payload.revision) return;
        await this.documents.patch(document.id, { status: "indexing" });
        try {
            const settings = this.settings();
            const pieces = chunkText(document.content, { size: settings.CHUNK_SIZE, overlap: settings.CHUNK_OVERLAP });
            // The vectors are made before the transaction (a call to a model may take seconds)
            const embedder = isEmbeddingsActive() ? activeEmbedder() : null;
            const vectors = embedder === null ? null
                : await this.embedAll(embedder, pieces, { purpose: "rag:ingest", userId: document.user_id });

            await withTransaction(async () => {
                const locked = await this.documents.findForJob(document.id, true);
                // Changed or deleted meanwhile: the newer job (or nobody) indexes it
                if (locked === null || locked.is_deleted || locked.revision !== payload.revision) return;
                const scopeKey = scopeKeyOf({ space: locked.space, collection: locked.collection });
                await this.removeChunks(locked.id);
                const saved = await this.chunks.insertMany(pieces.map((content, index) => ({
                    document_id: locked.id, scope_key: scopeKey, chunk_index: index, content,
                })));
                if (embedder !== null && vectors !== null) {
                    await this.vectors.save(saved.map((chunk, index) => ({
                        source: RAG_CHUNK_SOURCE, sourceId: String(chunk.id), scopeKey, model: embedder.modelKey, vector: vectors[index],
                    })));
                }
                await this.documents.patch(locked.id, { status: "indexed", chunk_count: saved.length, indexed_date: new Date(), error_message: null });
            });
        } catch (error) {
            // The queue tries again (the state says it waits); after the last attempt the document says why it failed
            await this.documents.patch(document.id, context?.isLastAttempt
                ? { status: "failed", error_message: errorText(error).slice(0, 300) }
                : { status: "queued" });
            throw error;
        }
    }

    /** The vectors of [texts], in batches of EMBEDDINGS.BATCH_SIZE. */
    private async embedAll(embedder: IEmbedder, texts: string[], context: AICallContext): Promise<number[][]> {
        const batchSize = ConfigManager.getInstance().getConfig().EMBEDDINGS.BATCH_SIZE;
        const vectors: number[][] = [];
        for (let start = 0; start < texts.length; start += batchSize) {
            vectors.push(...await embedder.embed(texts.slice(start, start + batchSize), "document", context));
        }
        return vectors;
    }

    /** Deletes the chunks of a document and their vectors (when the table of the vectors exists). */
    private async removeChunks(documentId: number): Promise<void> {
        const ids = await this.chunks.idsOf(documentId);
        if (ids.length > 0 && isModuleLoaded("embeddings")) {
            await this.vectors.removeItems(RAG_CHUNK_SOURCE, ids.map(String));
        }
        await this.chunks.removeOf(documentId);
    }

    /**
     * Deletes a document of [space] (null = any of the organization): it is marked deleted (its row keeps its key and its
     * revisions), and its text, chunks and vectors go, with the text read from its file (the extraction of the module
     * uploads) and the file itself, once no other document reads it. The person was told it cannot be undone: nothing of
     * what it said is kept.
     */
    async remove(space: string | null, id: number): Promise<RagDocument> {
        const { document, fileKey } = await withTransaction(async (manager) => {
            const found = await this.documents.findVisible(id, space);
            if (found === null) throw new RagError("NOT_FOUND", "Document not found");
            await this.removeChunks(found.id);
            await this.documents.patch(found.id, { is_deleted: true, chunk_count: 0, content: "" });
            if (found.extraction_id === null || !isModuleLoaded("uploads")) return { document: found, fileKey: null };
            await manager.query("UPDATE text_extractions SET text = NULL WHERE id = ?", [found.extraction_id]);
            const key = await this.unusedFileOf(manager, found.extraction_id);
            if (key !== null) await manager.query("DELETE FROM uploads WHERE storage_key = ?", [key]);
            return { document: found, fileKey: key };
        });
        // The bytes go once the rows are gone: a storage that fails leaves a file nobody reaches, never a source without its file
        if (fileKey !== null) await this.deleteFile(fileKey, document.id);
        return document;
    }

    /**
     * The key of the uploaded file [extractionId] was read from, when no document still reads it (an attachment moved
     * to the sources keeps its file, and so does a second source made from the same upload); else null.
     */
    private async unusedFileOf(manager: EntityManager, extractionId: number): Promise<string | null> {
        const [extraction] = await manager.query("SELECT source_key FROM text_extractions WHERE id = ?", [extractionId]) as { source_key: string }[];
        if (extraction === undefined) return null;
        const [users] = await manager.query(
            "SELECT COUNT(*) AS n FROM rag_documents d JOIN text_extractions e ON e.id = d.extraction_id WHERE e.source_key = ? AND d.is_deleted = 0",
            [extraction.source_key]) as { n: number | string }[];
        return Number(users?.n ?? 0) === 0 ? extraction.source_key : null;
    }

    /** Deletes the bytes of a removed source; a failure is logged (the document is already gone for the person). */
    private async deleteFile(key: string, documentId: number): Promise<void> {
        await getFileStorage().delete(key).catch((error: unknown) => insertLogBackend("remove", "RagService",
            `The file of the removed source ${documentId} could not be deleted: ${error instanceof Error ? error.message : String(error)}`,
            null, "ERROR", null, null).catch(() => undefined));
    }

    /** 3.1.9: deletes for good every document of [space] (the attachments of a conversation), with their chunks, vectors and versions. */
    async purgeSpace(space: string): Promise<number> {
        return withTransaction(async () => {
            const ids = await this.documents.idsInSpace(space);
            for (const id of ids) await this.removeChunks(id);
            await this.versions.removeOf(ids);
            await this.documents.removeIds(ids);
            return ids.length;
        });
    }

    /** 3.1.9: deletes for good one document of [space] (an attachment), with its chunks, vectors and versions. */
    async purgeDocument(space: string, id: number): Promise<RagDocument> {
        return withTransaction(async () => {
            const document = await this.documents.findVisible(id, space);
            if (document === null) throw new RagError("NOT_FOUND", "Document not found");
            await this.removeChunks(document.id);
            await this.versions.removeOf([document.id]);
            await this.documents.removeIds([document.id]);
            return document;
        });
    }

    /** 3.1.9: how many documents [space] keeps. */
    countInSpace(space: string): Promise<number> {
        return this.documents.countInSpace(space);
    }

    /**
     * 3.1.9: moves the document [id] of [fromSpace] (an attachment) to [target] (the sources): it is added there as a new
     * source, or as a new version of the source with its name (indexed again), and leaves [fromSpace].
     */
    async moveTo(fromSpace: string, id: number, target: RagScope, uploadedBy: string, checkRoom?: IngestInput["checkRoom"]): Promise<IngestResult> {
        const document = await this.documents.findVisible(id, fromSpace);
        if (document === null) throw new RagError("NOT_FOUND", "Document not found");
        const result = await this.ingest({ scope: target, source: document.source, text: document.content, title: document.title, uploadedBy,
                                           extractionId: document.extraction_id, checkRoom });
        await this.purgeDocument(fromSpace, document.id);
        return result;
    }

    /**
     * A document of [space] (null = any of the organization). In a client workspace of [agencyId], a document the
     * agency shares is found too (fromAgency: read only).
     */
    async get(space: string | null, id: number, agencyId: string | null = null): Promise<RagDocument & { fromAgency?: boolean }> {
        const document = await this.documents.findVisible(id, space);
        if (document !== null) return document;
        const shared = agencyId === null ? null : await runWithTenant(agencyId, () => this.documents.findVisible(id, null, true));
        if (shared === null) throw new RagError("NOT_FOUND", "Document not found");
        return { ...shared, fromAgency: true };
    }

    list(space: string | null, filters: Parameters<RagDocumentRepository["list"]>[1], page: number, size: number) {
        return this.documents.list(space, filters, page, size);
    }

    /** 3.1.17: who added each source, by name, for a list (the names of [userIds]). */
    uploaderNames(userIds: Array<string | null>): Promise<Map<string, string>> {
        return this.documents.namesOf(userIds);
    }

    /** The sources [agencyId] shares with its client workspaces (read only), the newest first. */
    listShared(agencyId: string, filters: Parameters<RagDocumentRepository["list"]>[1], page: number, size: number) {
        return runWithTenant(agencyId, () => this.documents.list(null, filters, page, size, true));
    }

    /**
     * The versions of a document of [space] (or one its agency shares): who added each one and when, the newest first.
     * fromAgency: it is a source of the agency (who added it is not shown to the client workspace).
     */
    async versionsOf(space: string | null, id: number, agencyId: string | null = null): Promise<{ fromAgency: boolean; versions: RagDocumentVersion[] }> {
        const document = await this.get(space, id, agencyId);
        if (!document.fromAgency) return { fromAgency: false, versions: await this.versions.of(document.id) };
        return { fromAgency: true, versions: await runWithTenant(agencyId!, () => this.versions.of(document.id)) };
    }

    /**
     * An agency shares (or stops sharing) a document of its own with the client workspaces it still owns. Only the
     * agency shape (TENANCY.SUB_ACCOUNTS) has client workspaces, and a client workspace shares nothing (NOT_AGENCY).
     */
    async setShared(organizationId: string | null, id: number, shared: boolean): Promise<RagDocument> {
        if (organizationId === null || !agencyEnabled() || (await parentOf(organizationId)) !== null) {
            throw new RagError("NOT_AGENCY", "Only an agency shares its sources with its client workspaces (TENANCY.SUB_ACCOUNTS)");
        }
        const document = await this.documents.findVisible(id, `${ORGANIZATION_SPACE_PREFIX}${organizationId}`);
        if (document === null) throw new RagError("NOT_FOUND", "Document not found");
        if (document.shared_with_clients !== shared) await this.documents.patch(document.id, { shared_with_clients: shared });
        return { ...document, shared_with_clients: shared };
    }

    /** The agency whose shared sources [organizationId] reads: it is a client workspace the agency still owns (else null). */
    async sharingAgencyOf(organizationId: string | null, manager: EntityManager | null = null): Promise<string | null> {
        if (organizationId === null || !agencyEnabled() || !(await ownedByAgency(organizationId, manager))) return null;
        return parentOf(organizationId, manager);
    }

    //*************************************** */
    //   Search and answers
    //*************************************** */

    /**
     * The [k] chunks of [scope] most related to [query] (see the top for the two modes). In a client workspace of
     * [agencyId], the sources the agency shares (same collection) are searched too, ranked the same way, and their
     * hits say fromAgency.
     */
    async search(scope: RagScope, query: string, k: number, context: AICallContext, agencyId: string | null = null): Promise<RagSearchResult> {
        const parts: RagSearchPart[] = [{ scope }];
        if (agencyId !== null) parts.push({ scope: { space: `${ORGANIZATION_SPACE_PREFIX}${agencyId}`, collection: scope.collection }, agencyId });
        return this.searchParts(parts, query, k, context);
    }

    /**
     * 3.1.9: the [k] chunks most related to [query] among [parts] (the sources of the request, the ones an agency shares,
     * the attachments of a conversation), each part ranked the same way, so their scores compare. 3.1.19: with
     * [minSimilarity], a hybrid search keeps only the chunks the vectors found that similar, and the ones found by words that have
     * at least half of the words of the question (hasTheWords): a price list says little to the vectors, and its words are exact. A
     * search by words alone has no similarity, and keeps every chunk it finds.
     */
    async searchParts(parts: RagSearchPart[], query: string, k: number, context: AICallContext,
                      options: { minSimilarity?: number } = {}): Promise<RagSearchResult> {
        const candidates = Math.min(MAX_CANDIDATES, k * CANDIDATES_PER_HIT);
        const terms = keywordTerms(query, MAX_TERMS);
        // Only the vectors of the active model (and its dimensions): a re-indexing never mixes two models
        const embedder = isEmbeddingsActive() ? activeEmbedder() : null;
        const mode: RagSearchMode = embedder === null ? "keywords" : "hybrid";
        if (parts.length === 0) return { hits: [], mode };
        const vector = embedder === null ? null : (await embedder.embed([query], "query", context))[0];
        const wanted = { terms, candidates, embedder, vector };
        const hits: RagHit[] = [];
        for (const part of parts) {
            const scopeKey = scopeKeyOf(part.scope);
            if (part.agencyId) {
                const agencyId = part.agencyId;
                const shared = await runWithTenant(agencyId, () => this.rank(scopeKey, wanted, true));
                hits.push(...shared.map(hit => ({ ...hit, fromAgency: true })));
            } else {
                const found = await this.rank(scopeKey, wanted, false);
                hits.push(...(part.attachment ? found.map(hit => ({ ...hit, attachment: true })) : found));
            }
        }
        // The same ranking in every part (FULLTEXT relevance, or RRF): the scores compare (a stable sort keeps the order of ties)
        const min = options.minSimilarity ?? 0;
        const kept = mode === "hybrid" && min > 0
            ? hits.filter(hit => (hit.similarity ?? 0) >= min || (hit.matchedBy.includes("keywords") && hasTheWords(query, hit.content))) : hits;
        return { hits: kept.sort((a, b) => b.score - a.score).slice(0, k), mode };
    }

    /** The chunks of one scope, by keywords or by keywords and vectors (in the organization of the context). */
    private async rank(scopeKey: string, wanted: { terms: string[]; candidates: number; embedder: IEmbedder | null; vector: number[] | null },
                       sharedOnly: boolean): Promise<RagHit[]> {
        const byKeywords = await this.chunks.keyword(scopeKey, wanted.terms, wanted.candidates, sharedOnly);
        if (wanted.embedder === null || wanted.vector === null) return byKeywords;
        // What the agency does not share is taken out after the search: more candidates, or its own files leave no place for the shared ones
        const nearest = await this.vectors.nearest(RAG_CHUNK_SOURCE, scopeKey, wanted.embedder.modelKey, wanted.vector,
            sharedOnly ? MAX_CANDIDATES : wanted.candidates);
        const found = await this.chunks.inScope(scopeKey, nearest.map(neighbour => Number(neighbour.sourceId)), sharedOnly);
        const byVectors = nearest
            .filter(neighbour => found.has(Number(neighbour.sourceId)))
            .map(neighbour => ({ ...found.get(Number(neighbour.sourceId))!, score: neighbour.similarity, similarity: neighbour.similarity }));
        return reciprocalRankFusion([byVectors, byKeywords], this.settings().RRF_K);
    }

    /** Answers [question] from the documents of [scope] (and the ones [agencyId] shares), with the citations checked by the code. */
    async ask(scope: RagScope, question: string, context: AICallContext, k: number = this.settings().TOP_K,
              agencyId: string | null = null): Promise<RagAnswer> {
        // The answers are written by a model of the AI layer: the documents and the searches work without it
        if (!isModuleActive("ai")) {
            throw new RagError("UNAVAILABLE", "The answers of the RAG need the module ai (MODULES.ai); POST /rag/search works without it");
        }
        const found = await this.search(scope, question, k, context, agencyId);
        const chat = this.chatClient();
        if (found.hits.length === 0) {
            return { answer: ownAnswer("rag.nothingFound", context.language), citations: [], grounded: false, hits: [], mode: found.mode, usage: emptyUsage(),
                     model: "", provider: chat.provider.name };
        }

        // The instructions are the prompt rag.answer of the registry (its version goes to ai_usage)
        const prompt = await prompts.get(GROUNDED_ANSWER_PROMPT).render({}, { userId: context.userId ?? null });
        const result = await chat.chat(prompt.toRequest(groundedQuestion(question, found.hits), { temperature: 0 }), prompt.context(context));
        const cited = extractCitations(result.text, found.hits.length);
        // OWASP LLM07: an answer that cites no source is not given as a fact (AI.RAG.REQUIRE_CITATIONS)
        const answer = cited.length === 0 && this.settings().REQUIRE_CITATIONS ? ownAnswer("rag.unconfirmed", context.language) : result.text;
        return {
            answer,
            citations: cited.map(n => citationOf(n, found.hits[n - 1])),
            grounded: cited.length > 0,
            hits: found.hits,
            mode: found.mode,
            usage: result.usage,
            model: result.model,
            provider: result.provider,
        };
    }
}

let applicationService: RagService | null = null;

/** The RAG of the application (one per process). */
export function ragService(): RagService {
    if (applicationService === null) applicationService = new RagService();
    return applicationService;
}

/** Registers the job of the ingestion in the queue (module rag). */
export function registerRagIngestJob(queue: Pick<JobQueue, "register">): void {
    queue.register(RAG_INGEST_JOB, (payload: IngestPayload, context) => ragService().runIngest(payload, context), { queue: "rag" });
}
