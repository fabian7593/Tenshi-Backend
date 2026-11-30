import { createHash } from "crypto";
import ConfigManager from "tenshi/config/ConfigManager";
import { AIClient, AICallContext } from "tenshi/ai/AIClient";
import { getAIClient } from "tenshi/ai/AI";
import { AIUsage, emptyUsage } from "tenshi/ai/AITypes";
import { chunkText } from "tenshi/ai/rag/TextChunker";
import { extractCitations, GROUNDED_ANSWER_PROMPT, groundedQuestion } from "tenshi/ai/rag/GroundedPrompt";
import { prompts } from "tenshi/ai/prompts/PromptRegistry";
import { RagHit, RagScope, RagSearchMode, scopeKeyOf } from "tenshi/ai/rag/RagTypes";
import { keywordTerms, reciprocalRankFusion } from "tenshi/ai/rag/Retrieval";
import { RAG_CHUNK_SOURCE, RagChunkRepository, RagDocumentRepository } from "tenshi/ai/rag/RagRepository";
import { RagDocument } from "tenshi/entity/RagDocument";
import { TextExtraction } from "tenshi/entity/TextExtraction";
import { activeEmbedder, isEmbeddingsActive } from "tenshi/embeddings/EmbedderFactory";
import { IEmbedder } from "tenshi/embeddings/EmbeddingTypes";
import { EmbeddingVectorRepository } from "tenshi/embeddings/EmbeddingVectorRepository";
import { OwnedTaskRepository } from "tenshi/uploads/OwnedTaskRepository";
import { isModuleActive, isModuleLoaded } from "tenshi/modules/ModuleRegistry";
import { withTransaction } from "tenshi/persistance/Transaction";
import { jobQueue, JobContext, JobQueue } from "tenshi/queue/JobQueue";
import { errorText, isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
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
               data, and an answer without a citation becomes UNCONFIRMED_ANSWER (AI.RAG.REQUIRE_CITATIONS).

    Every row belongs to the scope (owner + collection) and, multi-tenant, to the organization of the
    request: a search never reaches the chunks of another one.
*/

export const RAG_INGEST_JOB = "rag.ingest";

/** Answer when no chunk matches (the model is not called). */
export const NOTHING_FOUND_ANSWER = "I could not find anything about that in the documents.";

/** The answer when the model cited no source (AI.RAG.REQUIRE_CITATIONS: nothing unconfirmed is given as a fact). */
export const UNCONFIRMED_ANSWER = "I could not confirm that in the documents.";

/** Candidates each half of a hybrid search reads per wanted hit (the fusion keeps the best). */
const CANDIDATES_PER_HIT = 4;
const MAX_CANDIDATES = 100;
/** Search terms of a question. */
const MAX_TERMS = 16;
/** Characters of a chunk shown in a citation. */
const EXCERPT_CHARS = 200;

/** A refusal with the words of the API (the routes map the code to a status). */
export class RagError extends RuleError<"NOT_FOUND" | "NOT_READY" | "UNAVAILABLE"> {}

export interface IngestInput {
    scope: RagScope;
    source: string;
    text: string;
    title?: string | null;
    /** The text extraction it came from (set by ingestExtraction) */
    extractionId?: number | null;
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

/** The sha256 of a text (hex). */
function sha256(text: string): string {
    return createHash("sha256").update(text).digest("hex");
}

export class RagService {
    constructor(private readonly documents: RagDocumentRepository = new RagDocumentRepository(),
                private readonly chunks: RagChunkRepository = new RagChunkRepository(),
                private readonly vectors: EmbeddingVectorRepository = new EmbeddingVectorRepository(),
                private readonly queue: Pick<JobQueue, "enqueue"> = jobQueue,
                private readonly chatClient: () => AIClient = () => getAIClient("default")) {}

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
            const key = sha256(JSON.stringify([tenantId, input.scope.ownerId, input.scope.collection, input.source]));
            const hash = sha256(input.text);
            const existing = await this.documents.lockByKey(key);
            if (existing !== null && !existing.is_deleted && existing.content_hash === hash && existing.status !== "failed") {
                return { document: existing, changed: false };
            }

            const document = existing ?? Object.assign(new RagDocument(), {
                document_key: key, user_id: input.scope.ownerId, collection: input.scope.collection, source: input.source, revision: 0,
            });
            Object.assign(document, {
                title: input.title ?? null, content: input.text, content_hash: hash, char_count: input.text.length,
                revision: document.revision + 1, status: "queued", error_message: null, extraction_id: input.extractionId ?? null,
                is_deleted: false,
            });
            const saved = await this.documents.store(document);
            await this.queue.enqueue(RAG_INGEST_JOB, { documentId: saved.id, revision: saved.revision, tenantId } as IngestPayload,
                { idempotencyKey: `${RAG_INGEST_JOB}:${saved.id}:${saved.revision}`, queue: "rag", manager });
            return { document: saved, changed: true };
        });
    }

    /** Ingests the text of a finished extraction of [userId] (module uploads). */
    async ingestExtraction(scope: RagScope, userId: string, extractionId: number, title: string | null = null): Promise<IngestResult> {
        if (!isModuleActive("uploads")) {
            throw new RagError("UNAVAILABLE", "The text extractions need the module uploads (MODULES.uploads)");
        }
        const extraction = await new OwnedTaskRepository<TextExtraction>(TextExtraction).findVisible(extractionId, userId);
        if (extraction === null) throw new RagError("NOT_FOUND", "Extraction not found");
        if (extraction.status !== "completed" || !extraction.text) {
            throw new RagError("NOT_READY", "The text is not extracted yet");
        }
        return this.ingest({ scope, source: extraction.source_name, text: extraction.text, title, extractionId: extraction.id });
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
                const scopeKey = scopeKeyOf({ ownerId: locked.user_id, collection: locked.collection });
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

    /** Deletes a document of [userId] (null = any of the organization): it is marked deleted and its chunks and vectors go. */
    async remove(userId: string | null, id: number): Promise<RagDocument> {
        return withTransaction(async () => {
            const document = await this.documents.findVisible(id, userId);
            if (document === null) throw new RagError("NOT_FOUND", "Document not found");
            await this.removeChunks(document.id);
            await this.documents.patch(document.id, { is_deleted: true, chunk_count: 0 });
            return document;
        });
    }

    async get(userId: string | null, id: number): Promise<RagDocument> {
        const document = await this.documents.findVisible(id, userId);
        if (document === null) throw new RagError("NOT_FOUND", "Document not found");
        return document;
    }

    list(userId: string | null, filters: Parameters<RagDocumentRepository["list"]>[1], page: number, size: number) {
        return this.documents.list(userId, filters, page, size);
    }

    //*************************************** */
    //   Search and answers
    //*************************************** */

    /** The [k] chunks of [scope] most related to [query] (see the top for the two modes). */
    async search(scope: RagScope, query: string, k: number, context: AICallContext): Promise<RagSearchResult> {
        const scopeKey = scopeKeyOf(scope);
        const candidates = Math.min(MAX_CANDIDATES, k * CANDIDATES_PER_HIT);
        const byKeywords = await this.chunks.keyword(scopeKey, keywordTerms(query, MAX_TERMS), candidates);
        if (!isEmbeddingsActive()) {
            return { hits: byKeywords.slice(0, k), mode: "keywords" };
        }

        // Only the vectors of the active model (and its dimensions): a re-indexing never mixes two models
        const embedder = activeEmbedder();
        const [vector] = await embedder.embed([query], "query", context);
        const nearest = await this.vectors.nearest(RAG_CHUNK_SOURCE, scopeKey, embedder.modelKey, vector, candidates);
        const found = await this.chunks.inScope(scopeKey, nearest.map(neighbour => Number(neighbour.sourceId)));
        const byVectors = nearest
            .filter(neighbour => found.has(Number(neighbour.sourceId)))
            .map(neighbour => ({ ...found.get(Number(neighbour.sourceId))!, score: neighbour.similarity }));
        return { hits: reciprocalRankFusion([byVectors, byKeywords], this.settings().RRF_K).slice(0, k), mode: "hybrid" };
    }

    /** Answers [question] from the documents of [scope], with the citations checked by the code. */
    async ask(scope: RagScope, question: string, context: AICallContext, k: number = this.settings().TOP_K): Promise<RagAnswer> {
        // The answers are written by a model of the AI layer: the documents and the searches work without it
        if (!isModuleActive("ai")) {
            throw new RagError("UNAVAILABLE", "The answers of the RAG need the module ai (MODULES.ai); POST /rag/search works without it");
        }
        const found = await this.search(scope, question, k, context);
        const chat = this.chatClient();
        if (found.hits.length === 0) {
            return { answer: NOTHING_FOUND_ANSWER, citations: [], grounded: false, hits: [], mode: found.mode, usage: emptyUsage(),
                     model: "", provider: chat.provider.name };
        }

        // The instructions are the prompt rag.answer of the registry (its version goes to ai_usage)
        const prompt = await prompts.get(GROUNDED_ANSWER_PROMPT).render({}, { userId: context.userId ?? null });
        const result = await chat.chat(prompt.toRequest(groundedQuestion(question, found.hits), { temperature: 0 }), prompt.context(context));
        const cited = extractCitations(result.text, found.hits.length);
        // OWASP LLM09: an answer that cites no source is not given as a fact (AI.RAG.REQUIRE_CITATIONS)
        const answer = cited.length === 0 && this.settings().REQUIRE_CITATIONS ? UNCONFIRMED_ANSWER : result.text;
        return {
            answer,
            citations: cited.map(n => {
                const hit = found.hits[n - 1];
                return { n, documentId: hit.documentId, source: hit.source, title: hit.title, chunkIndex: hit.chunkIndex, excerpt: hit.content.slice(0, EXCERPT_CHARS) };
            }),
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
