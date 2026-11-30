import fs from 'fs';
import path from 'path';
import { EmbedPurpose, IEmbedder } from '@TenshiJS/embeddings/EmbeddingTypes';
import { LocalSession, LocalTensor } from '@TenshiJS/embeddings/LocalOnnxEmbedder';

/*
    Doubles of the embeddings for the tests: a tiny tokenizer.json written by hand (a WordPiece model of
    nine words that the real @huggingface/tokenizers reads), a fake ONNX session, and an embedder that
    answers the vectors a test chose. No model is ever downloaded nor loaded.
*/

export const TINY_VOCAB: Record<string, number> = { '[PAD]': 0, '[UNK]': 1, '[CLS]': 2, '[SEP]': 3, 'refund': 4, 'policy': 5, 'days': 6, '30': 7, '.': 8 };

/** A tokenizer.json of the HF format: lowercase, BERT words, [CLS] ... [SEP]. */
export function tinyTokenizerJson(): object {
    return {
        version: '1.0', truncation: null, padding: { pad_id: 0, pad_token: '[PAD]' },
        added_tokens: ['[PAD]', '[UNK]', '[CLS]', '[SEP]'].map((content, id) => ({ id, content, single_word: false, lstrip: false, rstrip: false, normalized: false, special: true })),
        normalizer: { type: 'BertNormalizer', clean_text: true, handle_chinese_chars: true, strip_accents: null, lowercase: true },
        pre_tokenizer: { type: 'BertPreTokenizer' },
        post_processor: {
            type: 'TemplateProcessing',
            single: [{ SpecialToken: { id: '[CLS]', type_id: 0 } }, { Sequence: { id: 'A', type_id: 0 } }, { SpecialToken: { id: '[SEP]', type_id: 0 } }],
            pair: [],
            special_tokens: { '[CLS]': { id: '[CLS]', ids: [2], tokens: ['[CLS]'] }, '[SEP]': { id: '[SEP]', ids: [3], tokens: ['[SEP]'] } },
        },
        decoder: null,
        model: { type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100, vocab: TINY_VOCAB },
    };
}

/** Writes the files of a "model" in [folder]: the tiny tokenizer and a model file that only has to exist. */
export function writeTinyModel(folder: string, options: { config?: boolean; modelFile?: string } = {}): void {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'tokenizer.json'), JSON.stringify(tinyTokenizerJson()));
    if (options.config !== false) fs.writeFileSync(path.join(folder, 'tokenizer_config.json'), JSON.stringify({ model_max_length: 512 }));
    fs.writeFileSync(path.join(folder, options.modelFile ?? 'model_optimized.onnx'), 'not a real model');
}

/**
 * A fake ONNX session: the vector of each token is its id in every dimension ([batch, tokens, hidden]),
 * or one row per text with "sentence_embedding". It keeps the feeds of every run.
 */
export class FakeSession implements LocalSession {
    readonly runs: Array<Record<string, any>> = [];

    constructor(readonly hidden: number, readonly inputNames: readonly string[] = ['input_ids', 'attention_mask', 'token_type_ids'],
                readonly outputNames: readonly string[] = ['last_hidden_state']) {}

    async run(feeds: Record<string, any>): Promise<Record<string, LocalTensor>> {
        this.runs.push(feeds);
        const ids = feeds.input_ids;
        const [batch, tokens] = ids.dims;
        if (this.outputNames.includes('sentence_embedding')) {
            const data = Array.from({ length: batch * this.hidden }, (_, i) => (i % this.hidden) + 1);
            return { sentence_embedding: { data, dims: [batch, this.hidden] } };
        }
        const data: number[] = [];
        for (let i = 0; i < batch * tokens; i++) {
            for (let h = 0; h < this.hidden; h++) data.push(Number(ids.data[i]) + h);
        }
        return { [this.outputNames[0]]: { data, dims: [batch, tokens, this.hidden] } };
    }
}

/** An embedder that answers the vector a test chose for each text (the default vector for any other). */
export class MappedEmbedder implements IEmbedder {
    readonly provider = 'fake';
    readonly sendsTextOutside = false;
    readonly calls: Array<{ texts: string[]; purpose: EmbedPurpose }> = [];

    constructor(readonly modelKey: string, private readonly vectors: Record<string, number[]>, private readonly fallback: number[]) {}

    async embed(texts: string[], purpose: EmbedPurpose): Promise<number[][]> {
        this.calls.push({ texts, purpose });
        return texts.map(text => this.vectors[text] ?? this.fallback);
    }
}
