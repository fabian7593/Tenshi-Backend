/*
    The types of retrieval-augmented generation (RAG, module rag): whose documents a search reads and
    what it finds.
*/

/**
 * Whose documents and which group: a search never leaves its scope (nor, multi-tenant, its organization).
 * 3.1.8: the documents are the sources of a space, the same owner as the wallet of credits (see RagSpace.ts).
 */
export interface RagScope {
    /** The space of the documents (spaceKeyOf): a person (its id), an organization ("org:<id>") or "*" (the system) */
    space: string;
    /** A group of documents ("default", "manuals"...) */
    collection: string;
}

/** How the chunks of a scope are found: by keywords (FULLTEXT) alone, or keywords and vectors (module embeddings). */
export type RagSearchMode = "keywords" | "hybrid";

/** A chunk found by a search. */
export interface RagHit {
    chunkId: number;
    documentId: number;
    /** The source of its document (a file name, a URL, a title): what a citation shows */
    source: string;
    title: string | null;
    chunkIndex: number;
    content: string;
    /** Bigger = more relevant. Its scale depends on the search: FULLTEXT relevance, similarity, or the fusion of both */
    score: number;
    /** 3.1.19: the similarity by meaning (0 to 1) when the vectors found it; absent for a hit found only by its words */
    similarity?: number;
    /** Which searches found it */
    matchedBy: Array<"keywords" | "vectors">;
    /** 3.1.8: a source the agency shares with this client workspace (read only), not one of the workspace */
    fromAgency?: boolean;
    /** 3.1.9: an attachment of the conversation, not one of the sources */
    attachment?: boolean;
}

/** The key of a scope in the tables ("<space>/<collection>"; "*" is the space of the documents of the system). */
export function scopeKeyOf(scope: RagScope): string {
    return `${scope.space}/${scope.collection}`;
}
