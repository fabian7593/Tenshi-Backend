/*
    The sources of the embeddings: what has a vector, so a re-indexing can embed all of it again with a
    new model. The module rag registers "rag_chunk"; an application registers its own:

        registerEmbeddingSource({
            name: "product",
            count: () => productRepository.countAll(),
            page: (afterId, limit) => productRepository.pageForEmbeddings(afterId, limit),
        });

    page() reads every organization (it runs inside withoutTenant) in the order of the ids, and each item
    says its organization and its owner: its vector is written in its organization, and with the
    provider "ai" the credits are spent by its owner.
*/

/** One item to embed. */
export interface EmbeddingSourceItem {
    id: number;
    text: string;
    /** The group its searches read (the RAG: "<owner>/<collection>") */
    scopeKey: string;
    tenantId: string | null;
    /** The user the AI credits are spent for (provider "ai"); null = the system */
    userId: string | null;
}

export interface EmbeddingSource {
    /** Saved with every vector ("rag_chunk"): letters, digits and "_" */
    name: string;
    /** How many items there are now (every organization) */
    count(): Promise<number>;
    /** The items with an id greater than [afterId], in id order, at most [limit] (every organization) */
    page(afterId: number, limit: number): Promise<EmbeddingSourceItem[]>;
}

const sources = new Map<string, EmbeddingSource>();

/** Registers (or replaces) a source of the embeddings. */
export function registerEmbeddingSource(source: EmbeddingSource): void {
    if (!source || !/^[a-z][a-z0-9_]{0,49}$/.test(String(source.name ?? ""))) {
        throw new Error('An embedding source needs a name of lowercase letters, digits and "_" (e.g. "rag_chunk")');
    }
    sources.set(source.name, source);
}

/** The sources, in the order of their names (a re-indexing walks them in this order). */
export function embeddingSources(): EmbeddingSource[] {
    return [...sources.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Tests only: forget a source. */
export function unregisterEmbeddingSource(name: string): void {
    sources.delete(name);
}
