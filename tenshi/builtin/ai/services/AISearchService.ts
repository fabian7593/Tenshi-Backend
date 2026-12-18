import { config } from "@TenshiJS/index";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { activeEmbedder, isEmbeddingsActive } from "@TenshiJS/embeddings/EmbedderFactory";
import { EmbeddingVectorRepository } from "@TenshiJS/embeddings/EmbeddingVectorRepository";
import { keywordTerms, termCoverage } from "@TenshiJS/ai/rag/Retrieval";
import { ragService, RagSearchPart } from "@TenshiJS/ai/rag/RagService";
import { RagHit } from "@TenshiJS/ai/rag/RagTypes";
import { sharingAgencyOfRequest, spaceOfUser } from "@TenshiJS/ai/rag/RagAccess";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { AI_MESSAGE_SOURCE, conversationScopeKey, SEARCHED_KINDS } from "@TenshiJS/ai/search/ConversationIndex";
import { CHAT_COLLECTION } from "@TenshiJS/builtin/ai/utils/CompanyFiles";
import { SearchQuery } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { isAIPieceOn } from "tenshi/ai/AIFeatures";

/*
    3.1.13, the search by meaning (GET /ai/search, the section of Ctrl+K): what a person may read that is about the query,
    even when it uses other words ("how much do we charge for shipping" finds "the delivery costs..."):

      - the sources: the hybrid search of the RAG (keywords + vectors, fused with RRF) over the same sources the chat reads
        with sources: true (the ones of the person or company, and the ones its agency shares);
      - the conversations: the person's (in the active organization) and the ones shared with them (3.1.11). By their words
        (the terms of the query in the messages) and, with the module embeddings, by the vectors of the messages
        (ConversationIndex.ts), fused with RRF. One hit per conversation, its best message, with a short excerpt.

    Searching never calls a chat model: with the local model of the embeddings (the default) it costs nothing. "Ask the AI"
    is the chat (POST /ai/chat with sources: true), which spends credits as always.
*/

/** The conversations the person may read: theirs in the active organization, and the ones of others shared with them there. */
const VISIBLE_CONVERSATION = "c.is_deleted = 0 AND ((c.user_id = ? AND c.tenant_id <=> ?) OR (c.tenant_id = ? AND c.user_id <> ? AND "
    + "(c.shared_with = 'organization' OR (c.shared_with = 'people' AND EXISTS (SELECT 1 FROM ai_conversation_shares s "
    + "WHERE s.conversation_id = c.id AND s.user_id = ?)))))";

/** The messages a search reads: questions and answers of the history (never the steps of a run). */
const SEARCHED_MESSAGE = "m.kind IN (?) AND m.role IN ('user', 'assistant') AND m.content <> ''";

const MESSAGE_COLUMNS = "m.id, m.conversation_id, m.role, m.content, m.created_date, c.title, c.user_id, u.first_name, u.last_name, u.email";

/** The messages of the visible conversations that have any of the terms (REGEXP), the newest first. */
const BY_WORDS_SQL = "SELECT " + MESSAGE_COLUMNS + " FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id "
    + "LEFT JOIN users u ON u.id = c.user_id WHERE " + VISIBLE_CONVERSATION + " AND " + SEARCHED_MESSAGE
    + " AND m.content REGEXP ? ORDER BY m.id DESC LIMIT ?";

/** The messages [ids] (the ones the vectors found) that are of visible conversations. */
const BY_IDS_SQL = "SELECT " + MESSAGE_COLUMNS + " FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id "
    + "LEFT JOIN users u ON u.id = c.user_id WHERE m.id IN (?) AND " + VISIBLE_CONVERSATION + " AND " + SEARCHED_MESSAGE;

/** Candidates read by each half of the search of the conversations. */
const CANDIDATES = 60;

/** The most owners (of conversations shared with the person) whose vectors are read. */
const MAX_SHARING_OWNERS = 20;

/** Parts of the files read for each one shown (the hits are parts, and the list shows files). */
const PARTS_OF_A_FILE = 4;

/** Around the first term found, the characters of an excerpt. */
const EXCERPT_CHARS = 220;

interface MessageRow {
    id: number;
    conversation_id: string;
    role: string;
    content: string;
    created_date: Date;
    title: string;
    user_id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
}

interface MessageHit {
    row: MessageRow;
    score: number;
    matchedBy: Array<"keywords" | "vectors">;
}

/** Reciprocal Rank Fusion of rankings of messages (the same rule as the RAG: 1 / (k + position)). */
export function fuseMessageRankings(rankings: MessageHit[][], k: number): MessageHit[] {
    const fused = new Map<number, MessageHit>();
    for (const ranking of rankings) {
        ranking.forEach((hit, index) => {
            const contribution = 1 / (k + index + 1);
            const existing = fused.get(hit.row.id);
            fused.set(hit.row.id, existing
                ? { ...existing, score: existing.score + contribution, matchedBy: [...new Set([...existing.matchedBy, ...hit.matchedBy])] }
                : { ...hit, score: contribution });
        });
    }
    return [...fused.values()].sort((a, b) => b.score - a.score);
}

/** A short piece of [text] around the first of [terms] it has (its beginning when it has none). */
export function excerptOf(text: string, terms: string[], size: number = EXCERPT_CHARS): string {
    const clean = String(text ?? "").replace(/\s+/g, " ").trim();
    if (clean.length <= size) return clean;
    const lower = clean.toLowerCase();
    const positions = terms.map(term => lower.indexOf(term)).filter(position => position >= 0);
    const at = positions.length > 0 ? Math.min(...positions) : 0;
    const start = Math.max(0, Math.min(at - Math.floor(size / 3), clean.length - size));
    return `${start > 0 ? "…" : ""}${clean.slice(start, start + size).trim()}${start + size < clean.length ? "…" : ""}`;
}

/** The pattern of REGEXP that finds any of [terms] (the terms are letters and digits only: nothing to escape). */
export function termsPattern(terms: string[]): string | null {
    const safe = terms.filter(term => /^[\p{L}\p{N}]+$/u.test(term));
    return safe.length === 0 ? null : `(${safe.join("|")})`;
}

export class AISearchService {
    async search(viewer: AIViewer, query: SearchQuery) {
        const embedder = isEmbeddingsActive() ? activeEmbedder() : null;
        const terms = keywordTerms(query.q);
        // 3.1.14: with the chat off (AI.FEATURES.CHAT) its conversations cannot be opened, so they are not searched
        const conversations = isAIPieceOn("chat") ? await this.conversations(viewer, query, terms, embedder) : [];
        const sources = await this.sources(viewer, query);
        return { query: query.q, mode: embedder === null ? "keywords" : "hybrid", sources, conversations };
    }

    /** The sources the chat with sources reads, ranked by the RAG (none without the module rag). */
    private async sources(viewer: AIViewer, query: SearchQuery) {
        if (!isModuleActive("rag")) return [];
        const parts: RagSearchPart[] = [{ scope: { space: spaceOfUser(viewer.userId), collection: CHAT_COLLECTION } }];
        const agencyId = await sharingAgencyOfRequest();
        if (agencyId !== null) parts.push({ scope: { space: `${ORGANIZATION_SPACE_PREFIX}${agencyId}`, collection: CHAT_COLLECTION }, agencyId });
        // 3.2.3: one hit for each file, its best part. The parts of a long file would fill the list with its name
        const found = await ragService().searchParts(parts, query.q, query.limit * PARTS_OF_A_FILE, { purpose: "search", userId: viewer.userId });
        const terms = keywordTerms(query.q);
        const seen = new Set<number>();
        const best = found.hits.filter(hit => !seen.has(hit.documentId) && seen.add(hit.documentId)).slice(0, query.limit);
        return best.map((hit: RagHit) => ({
            document_id: hit.documentId,
            source: hit.source,
            title: hit.title,
            excerpt: excerptOf(hit.content, terms),
            from_agency: hit.fromAgency === true,
            matched_by: hit.matchedBy,
        }));
    }

    /** The conversations the person may read that are about the query: one per conversation, its best message. */
    private async conversations(viewer: AIViewer, query: SearchQuery, terms: string[], embedder: ReturnType<typeof activeEmbedder> | null) {
        const organizationId = currentOrganizationId();
        const visible = [viewer.userId, organizationId, organizationId, viewer.userId, viewer.userId];
        const ds = await Database.getInstance();
        const rankings: MessageHit[][] = [];

        // By their words: the messages that have any term, the ones with more of the terms first (then the newest)
        const pattern = termsPattern(terms);
        if (pattern !== null) {
            const rows: MessageRow[] = await ds.query(BY_WORDS_SQL, [...visible, SEARCHED_KINDS, pattern, CANDIDATES]);
            rankings.push(rows
                .map(row => ({ row, score: termCoverage(terms, row.content), matchedBy: ["keywords"] as MessageHit["matchedBy"] }))
                .sort((a, b) => b.score - a.score));
        }

        // By meaning: the vectors of the scope of the person and of each one who shared with them, then only what they may read
        if (embedder !== null) {
            const owners: Array<{ user_id: string }> = organizationId === null ? [] : await ds.query(
                "SELECT DISTINCT c.user_id FROM ai_conversations c WHERE c.tenant_id = ? AND c.user_id <> ? AND c.is_deleted = 0 AND "
                + "(c.shared_with = 'organization' OR (c.shared_with = 'people' AND EXISTS (SELECT 1 FROM ai_conversation_shares s "
                + "WHERE s.conversation_id = c.id AND s.user_id = ?))) LIMIT ?", [organizationId, viewer.userId, viewer.userId, MAX_SHARING_OWNERS]);
            const [vector] = await embedder.embed([query.q], "query", { purpose: "search", userId: viewer.userId });
            const vectors = new EmbeddingVectorRepository();
            const neighbours = [];
            for (const owner of [viewer.userId, ...owners.map(row => String(row.user_id))]) {
                neighbours.push(...await vectors.nearest(AI_MESSAGE_SOURCE, conversationScopeKey(owner), embedder.modelKey, vector, CANDIDATES));
            }
            neighbours.sort((a, b) => b.similarity - a.similarity);
            const ids = neighbours.slice(0, CANDIDATES).map(neighbour => Number(neighbour.sourceId));
            const rows: MessageRow[] = ids.length === 0 ? [] : await ds.query(BY_IDS_SQL, [ids, ...visible, SEARCHED_KINDS]);
            const byId = new Map(rows.map(row => [Number(row.id), row]));
            rankings.push(neighbours
                .filter(neighbour => byId.has(Number(neighbour.sourceId)))
                .map(neighbour => ({ row: byId.get(Number(neighbour.sourceId))!, score: neighbour.similarity, matchedBy: ["vectors"] as MessageHit["matchedBy"] })));
        }

        const fused = fuseMessageRankings(rankings, config.AI.RAG.RRF_K);
        const seen = new Set<string>();
        const best: MessageHit[] = [];
        for (const hit of fused) {
            if (seen.has(hit.row.conversation_id)) continue;
            seen.add(hit.row.conversation_id);
            best.push(hit);
            if (best.length >= query.limit) break;
        }
        return best.map(hit => ({
            conversation_id: hit.row.conversation_id,
            title: hit.row.title,
            message_id: Number(hit.row.id),
            role: hit.row.role,
            excerpt: excerptOf(hit.row.content, terms),
            // null = mine; else who shared it with me
            owner: String(hit.row.user_id) === viewer.userId ? null
                : { id: String(hit.row.user_id), name: [hit.row.first_name, hit.row.last_name].filter(Boolean).join(" ") || hit.row.email || "" },
            matched_by: hit.matchedBy,
        }));
    }
}
