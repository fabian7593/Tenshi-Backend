import { AIClient } from "tenshi/ai/AIClient";
import { EmbedContext, EmbedPurpose, IEmbedder, normalizeVector } from "tenshi/embeddings/EmbeddingTypes";

/*
    The embeddings of the AI layer (EMBEDDINGS.PROVIDER = "ai"): the embed() of a profile of AI.PROFILES
    (EMBEDDINGS.AI_PROFILE). Every call goes through AIClient, so it is accounted in ai_usage and, with
    the module credits on, it holds and spends AI credits of the owner of the context.

    WARNING: every text is SENT to that provider and spends tokens. The configuration says it (the
    comment of EMBEDDINGS) and so does the start (embeddingsWarnings). "local" keeps them here, for free.
*/
export class AIEmbedder implements IEmbedder {
    readonly provider = "ai";
    readonly sendsTextOutside = true;
    readonly modelKey: string;

    constructor(private readonly client: AIClient) {
        this.modelKey = `ai:${client.provider.name}/${client.provider.defaultEmbeddingModel}`;
    }

    async embed(texts: string[], _purpose: EmbedPurpose, context: EmbedContext): Promise<number[][]> {
        const result = await this.client.embed(texts, context);
        // Most providers already answer unit vectors; the cosine distance does not need it, the matcher's scores are clearer with it
        return result.vectors.map(normalizeVector);
    }
}
