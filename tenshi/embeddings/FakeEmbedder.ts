import { hashingEmbedding } from "tenshi/ai/providers/FakeProvider";
import { EmbedPurpose, IEmbedder } from "tenshi/embeddings/EmbeddingTypes";

/*
    Deterministic embeddings for the tests and for working offline (EMBEDDINGS.PROVIDER = "fake"; the
    production guard refuses it). Each word adds to one dimension (the "hashing" vectors of the fake AI
    provider), so texts that share words are near each other. The same text always gives the same vector.
*/
export class FakeEmbedder implements IEmbedder {
    readonly provider = "fake";
    readonly sendsTextOutside = false;
    readonly modelKey: string;
    /** Every call, so a test can check what was embedded */
    readonly calls: Array<{ texts: string[]; purpose: EmbedPurpose }> = [];

    constructor(readonly dimensions: number = 384) {
        this.modelKey = `fake:hashing-${dimensions}`;
    }

    async embed(texts: string[], purpose: EmbedPurpose): Promise<number[][]> {
        this.calls.push({ texts: [...texts], purpose });
        return texts.map(text => hashingEmbedding(text, this.dimensions));
    }
}
