import ConfigManager from '@TenshiJS/config/ConfigManager';
import { cosineSimilarity } from '@TenshiJS/ai/rag/Retrieval';
import { LocalOnnxEmbedder } from '@TenshiJS/embeddings/LocalOnnxEmbedder';
import { missingLocalModelFiles } from '@TenshiJS/embeddings/LocalModelFiles';

/*
    Smoke test of the REAL local embedding model (no cost, no network: the model must already be on the
    disk). Opt-in: it only runs with
        TENSHI_EMBEDDINGS_REAL_TESTS=1
    the package onnxruntime-node installed (npm install) and the files of EMBEDDINGS.LOCAL in its folder
    (npm run embeddings:download -- --yes), or TENSHI_EMBEDDINGS_TEST_PATH with a folder that has them.
    Nothing is downloaded here. A real model gives other numbers than the fake one: the assertions check
    the shape and that two sentences with the same meaning are nearer than two unrelated ones.
*/

const enabled = process.env.TENSHI_EMBEDDINGS_REAL_TESTS === '1';
const settings = {
    ...ConfigManager.getInstance().getConfig().EMBEDDINGS.LOCAL,
    ...(process.env.TENSHI_EMBEDDINGS_TEST_PATH ? { PATH: process.env.TENSHI_EMBEDDINGS_TEST_PATH } : {}),
};

(enabled ? describe : describe.skip)('local embeddings smoke test (opt-in: TENSHI_EMBEDDINGS_REAL_TESTS=1)', () => {
    it('the model files are there (this test never downloads them)', () => {
        expect(missingLocalModelFiles(settings)).toEqual([]);
    });

    it('embeds Spanish and English: the same meaning is near, another topic is far', async () => {
        const embedder = new LocalOnnxEmbedder(settings);
        const [refundEs, refundEn, weather] = await embedder.embed([
            'Puedes pedir un reembolso dentro de los 30 días posteriores a la compra.',
            'You can ask for a refund within 30 days of the purchase.',
            'Mañana va a llover en la montaña.',
        ], 'document');
        expect(refundEs).toHaveLength(settings.DIMENSIONS);
        expect(Math.sqrt(refundEs.reduce((sum, value) => sum + value * value, 0))).toBeCloseTo(1, 3);
        expect(cosineSimilarity(refundEs, refundEn)).toBeGreaterThan(cosineSimilarity(refundEs, weather));
        // The same text gives the same vector
        const [again] = await embedder.embed(['Puedes pedir un reembolso dentro de los 30 días posteriores a la compra.'], 'document');
        expect(cosineSimilarity(again, refundEs)).toBeCloseTo(1, 5);
    }, 120_000);
});
