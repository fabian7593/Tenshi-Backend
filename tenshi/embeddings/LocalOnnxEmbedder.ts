import fs from "fs";
import { LocalEmbeddingsConfig } from "tenshi/config/ConfigManager";
import { EmbeddingsError, EmbedPurpose, IEmbedder, normalizeVector } from "tenshi/embeddings/EmbeddingTypes";
import { localModelFiles, missingLocalModelFiles } from "tenshi/embeddings/LocalModelFiles";

/*
    The local embeddings (EMBEDDINGS.PROVIDER = "local", the default): an ONNX model that runs inside
    Node, so the texts never leave this server and nothing is paid. Two optional packages do the work:

        @huggingface/tokenizers   the tokenizer of the model (tokenizer.json), pure JavaScript
        onnxruntime-node          runs the model (model_optimized.onnx)

    For each batch of texts: tokenize (cut at LOCAL.MAX_TOKENS), pad to the longest, run the model,
    average the token vectors of the real tokens (mean pooling, what sentence-transformers models do)
    and normalize. Nothing is loaded until the first call, and nothing is ever downloaded here: the
    files must already be in LOCAL.PATH (see LocalModelFiles.ts).
*/

/** What a tokenizer gives for one text. */
export interface LocalEncoding {
    ids: number[];
    attention_mask: number[];
    token_type_ids?: number[];
}

export interface LocalTokenizer {
    encode(text: string, options: { add_special_tokens: boolean; return_token_type_ids: boolean }): LocalEncoding;
}

/** An output of the model: its numbers and their shape ([batch, tokens, hidden] or [batch, hidden]). */
export interface LocalTensor {
    data: ArrayLike<number>;
    dims: readonly number[];
}

export interface LocalSession {
    readonly inputNames: readonly string[];
    readonly outputNames: readonly string[];
    run(feeds: Record<string, unknown>): Promise<Record<string, LocalTensor>>;
}

/** The two optional packages behind an interface (the tests give fakes of it). */
export interface LocalRuntime {
    tokenizer(tokenizerJson: object, tokenizerConfig: object): LocalTokenizer;
    session(modelFile: string, threads: number): Promise<LocalSession>;
    int64Tensor(values: BigInt64Array, dims: number[]): unknown;
}

/**
 * The packages the local provider needs. @huggingface/tokenizers is small (optionalDependencies);
 * onnxruntime-node weighs about 300 MB, so it is an optional peer dependency: npm never downloads it
 * by itself, the project installs it only when it uses the local provider (npm install onnxruntime-node).
 */
export const LOCAL_MODEL_PACKAGES: ReadonlyArray<string> = Object.freeze(["onnxruntime-node", "@huggingface/tokenizers"]);

/** The runtime of the real packages, loaded when first used (a missing one is a clear error). */
export function packageRuntime(load: (name: string) => any = (name) => require(name)): LocalRuntime {
    const required = (name: string) => {
        try {
            return load(name);
        } catch {
            throw new EmbeddingsError("LIBRARY_MISSING",
                `The local embeddings need the package ${name}: npm install ${name} (it is not installed by default), or set EMBEDDINGS.PROVIDER to another provider`);
        }
    };
    return {
        tokenizer: (json, config) => new (required("@huggingface/tokenizers").Tokenizer)(json, config),
        session: (file, threads) => required("onnxruntime-node").InferenceSession.create(file, threads > 0 ? { intraOpNumThreads: threads } : {}),
        int64Tensor: (values, dims) => new (required("onnxruntime-node").Tensor)("int64", values, dims),
    };
}

/** [encoding] cut at [maxTokens] tokens, keeping its last token (the end mark of the model). */
export function truncateEncoding(encoding: LocalEncoding, maxTokens: number): LocalEncoding {
    if (encoding.ids.length <= maxTokens) return encoding;
    const keep = (values: number[]) => [...values.slice(0, maxTokens - 1), values[values.length - 1]];
    return {
        ids: keep(encoding.ids),
        attention_mask: keep(encoding.attention_mask),
        token_type_ids: encoding.token_type_ids ? keep(encoding.token_type_ids) : undefined,
    };
}

/** The average of the token vectors of each text, only over its real tokens (mask 1). */
export function meanPool(output: LocalTensor, masks: number[][]): number[][] {
    const [batch, tokens, hidden] = output.dims;
    const vectors: number[][] = [];
    for (let row = 0; row < batch; row++) {
        const sum = new Array<number>(hidden).fill(0);
        let count = 0;
        for (let token = 0; token < tokens; token++) {
            if (masks[row]?.[token] !== 1) continue;
            count++;
            const offset = (row * tokens + token) * hidden;
            for (let i = 0; i < hidden; i++) sum[i] += Number(output.data[offset + i]);
        }
        vectors.push(sum.map(value => (count === 0 ? 0 : value / count)));
    }
    return vectors;
}

/** The rows of an output that is already one vector per text ([batch, hidden]). */
function rowsOf(output: LocalTensor): number[][] {
    const [batch, hidden] = output.dims;
    return Array.from({ length: batch }, (_, row) => Array.from({ length: hidden }, (_, i) => Number(output.data[row * hidden + i])));
}

interface LoadedModel {
    tokenizer: LocalTokenizer;
    session: LocalSession;
    padId: number;
}

export class LocalOnnxEmbedder implements IEmbedder {
    readonly provider = "local";
    readonly sendsTextOutside = false;
    readonly modelKey: string;
    private loaded: Promise<LoadedModel> | null = null;

    constructor(private readonly settings: LocalEmbeddingsConfig, private readonly runtime: LocalRuntime = packageRuntime()) {
        this.modelKey = `local:${settings.MODEL}`;
    }

    async embed(texts: string[], purpose: EmbedPurpose): Promise<number[][]> {
        if (texts.length === 0) return [];
        const model = await this.load();
        const prefix = purpose === "query" ? this.settings.QUERY_PREFIX : this.settings.DOCUMENT_PREFIX;
        const encodings = texts.map(text => truncateEncoding(
            model.tokenizer.encode(`${prefix}${text}`, { add_special_tokens: true, return_token_type_ids: true }), this.settings.MAX_TOKENS));

        // One rectangle of tokens: the shorter texts are padded (mask 0, the model ignores them).
        // Every token of an encoding is real (the tokenizer does not pad: this code does)
        const width = Math.max(...encodings.map(encoding => encoding.ids.length));
        const ids = new BigInt64Array(texts.length * width).fill(BigInt(model.padId));
        const mask = new BigInt64Array(texts.length * width);
        const types = new BigInt64Array(texts.length * width);
        const masks = encodings.map((encoding, row) => {
            encoding.ids.forEach((id, column) => {
                ids[row * width + column] = BigInt(id);
                mask[row * width + column] = 1n;
                types[row * width + column] = BigInt(encoding.token_type_ids?.[column] ?? 0);
            });
            return Array.from({ length: width }, (_, column) => (column < encoding.ids.length ? 1 : 0));
        });

        const dims = [texts.length, width];
        const inputs: Record<string, BigInt64Array> = { input_ids: ids, attention_mask: mask, token_type_ids: types };
        const feeds: Record<string, unknown> = {};
        for (const name of model.session.inputNames) {
            if (inputs[name] !== undefined) feeds[name] = this.runtime.int64Tensor(inputs[name], dims);
        }
        const outputs = await model.session.run(feeds);
        // Some exports already give the sentence vector; else the first output is the vector of each token
        const output = outputs[model.session.outputNames.includes("sentence_embedding") ? "sentence_embedding" : model.session.outputNames[0]];
        const vectors = output.dims.length === 3 ? meanPool(output, masks) : rowsOf(output);
        if (vectors[0].length !== this.settings.DIMENSIONS) {
            throw new EmbeddingsError("BAD_MODEL", `The model ${this.settings.MODEL} gives vectors of ${vectors[0].length} numbers, ` +
                `but EMBEDDINGS.LOCAL.DIMENSIONS is ${this.settings.DIMENSIONS}: write the real number`);
        }
        return vectors.map(normalizeVector);
    }

    /** Loads the tokenizer and the model once (a failure is tried again by the next call). */
    private load(): Promise<LoadedModel> {
        if (this.loaded === null) {
            this.loaded = this.read().catch((error) => {
                this.loaded = null;
                throw error;
            });
        }
        return this.loaded;
    }

    private async read(): Promise<LoadedModel> {
        const missing = missingLocalModelFiles(this.settings);
        if (missing.length > 0) {
            throw new EmbeddingsError("MODEL_MISSING", `The local embedding model is not in ${localModelFiles(this.settings).folder} ` +
                `(missing: ${missing.join(", ")}): npm run embeddings:download -- --yes, or set EMBEDDINGS.LOCAL.PATH`);
        }
        const files = localModelFiles(this.settings);
        const tokenizerJson = JSON.parse(fs.readFileSync(files.tokenizer, "utf8"));
        const tokenizerConfig = fs.existsSync(files.tokenizerConfig) ? JSON.parse(fs.readFileSync(files.tokenizerConfig, "utf8")) : {};
        return {
            tokenizer: this.runtime.tokenizer(tokenizerJson, tokenizerConfig),
            session: await this.runtime.session(files.model, this.settings.THREADS),
            padId: Number(tokenizerJson?.padding?.pad_id ?? 0),
        };
    }
}
