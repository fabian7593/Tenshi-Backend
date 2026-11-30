/*
    The types of retrieval-augmented generation (RAG, module rag): whose documents a search reads and
    what it finds.
*/

/** Whose documents and which group: a search never leaves its scope (nor, multi-tenant, its organization). */
export interface RagScope {
    /** The owner of the documents (null = documents of the system) */
    ownerId: string | null;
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
    /** Which searches found it */
    matchedBy: Array<"keywords" | "vectors">;
}

/** The key of a scope in the tables ("<owner>/<collection>"; "*" is the owner of the documents of the system). */
export function scopeKeyOf(scope: RagScope): string {
    return `${scope.ownerId ?? "*"}/${scope.collection}`;
}
