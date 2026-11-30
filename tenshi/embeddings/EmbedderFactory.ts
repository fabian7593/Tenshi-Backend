import ConfigManager, { EmbeddingsConfig } from "tenshi/config/ConfigManager";
import { getAIClient } from "tenshi/ai/AI";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { EmbeddingsError, IEmbedder } from "tenshi/embeddings/EmbeddingTypes";
import { AIEmbedder } from "tenshi/embeddings/AIEmbedder";
import { FakeEmbedder } from "tenshi/embeddings/FakeEmbedder";
import { LocalOnnxEmbedder } from "tenshi/embeddings/LocalOnnxEmbedder";

/*
    The factory of the embedders: the one of EMBEDDINGS.PROVIDER, built once and built again when
    EMBEDDINGS changes (a hot reload switches the model without a restart; the job of the queue then
    re-indexes, see EmbeddingIndex.ts).

        if (isEmbeddingsActive()) { const vectors = await activeEmbedder().embed(texts, "document", context); }
*/

let cached: { signature: string; embedder: IEmbedder } | null = null;
let custom: IEmbedder | null = null;

/** Whether the vectors are on: the module embeddings is on and loaded (else the RAG searches by keywords only). */
export function isEmbeddingsActive(): boolean {
    return isModuleActive("embeddings");
}

/** A new embedder for [settings] (the Factory). */
export function createEmbedder(settings: EmbeddingsConfig): IEmbedder {
    switch (settings.PROVIDER) {
        case "local":
            return new LocalOnnxEmbedder(settings.LOCAL);
        case "ai":
            return new AIEmbedder(getAIClient(settings.AI_PROFILE));
        case "fake":
            return new FakeEmbedder(settings.FAKE_DIMENSIONS);
        default:
            throw new EmbeddingsError("PROVIDER", `EMBEDDINGS.PROVIDER "${String(settings.PROVIDER).slice(0, 30)}" is not one of local, ai, fake`);
    }
}

/** The embedder of the configuration in use (or the one given to useEmbedder). */
export function activeEmbedder(): IEmbedder {
    if (custom !== null) return custom;
    const settings = ConfigManager.getInstance().getConfig().EMBEDDINGS;
    // The AI layer keeps its own clients (and forgets them when AI changes): its wrapper is cheap, never kept
    if (settings.PROVIDER === "ai") return createEmbedder(settings);
    // The local model is loaded once per settings (a change of EMBEDDINGS builds a new one)
    const signature = JSON.stringify(settings);
    if (cached === null || cached.signature !== signature) {
        cached = { signature, embedder: createEmbedder(settings) };
    }
    return cached.embedder;
}

/** Uses [embedder] instead of the configuration (tests, or an embedder of the application). null = the configuration again. */
export function useEmbedder(embedder: IEmbedder | null): void {
    custom = embedder;
    cached = null;
}
