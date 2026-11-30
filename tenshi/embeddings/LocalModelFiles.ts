import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { LocalEmbeddingsConfig, resolveAppFile } from "tenshi/config/ConfigManager";

/*
    The files of the local embedding model (EMBEDDINGS.LOCAL). Tenshi never downloads them by itself:
    the start only checks they are there, and `npm run embeddings:download -- --yes` (tenshi/cli/embeddings.ts)
    copies them from Hugging Face when the owner of the server decides it.

    The recommended model (the default of EMBEDDINGS.LOCAL.MODEL):
        Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q
        https://huggingface.co/Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q
        the ONNX (quantized) export of sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2, the
        multilingual model of fastembed: 50+ languages (Spanish and English among them), 384 dimensions,
        Apache-2.0, about 240 MB (model_optimized.onnx 224 MB + tokenizer.json 17 MB).
*/

/** The exact version of a model that Tenshi downloads and checks: one commit of its repository and the SHA-256 of each file. */
export interface ModelPins {
    /** The commit of the repository of the model (never "main": a model that changes later is not the one that was checked) */
    revision: string;
    /** The SHA-256 (lowercase hex) of each file of the model that is downloaded */
    sha256: Record<string, string>;
}

export const RECOMMENDED_LOCAL_MODEL = Object.freeze({
    model: "Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q",
    url: "https://huggingface.co/Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q",
    license: "Apache-2.0",
    megabytes: 240,
    dimensions: 384,
    /** The commit and the hashes of the files of the recommended model (the ones the download verifies) */
    pins: Object.freeze({
        revision: "faf4aa4225822f3bc6376869cb1164e8e3feedd0",
        sha256: Object.freeze({
            "model_optimized.onnx": "634d0f66c29dc934c8fa72b8a4fe91dd4d420a22f1d82a241058d4316e659a99",
            "tokenizer.json": "fa685fc160bbdbab64058d4fc91b60e62d207e8dc60b9af5c002c5ab946ded00",
            "tokenizer_config.json": "0666eebf692422757e1dddf3c9fb1ded73ba3dc726c5828671fc89e45bf3609f",
        }),
    }) as ModelPins,
});
/** Where each file of the model is (LOCAL.PATH relative to the project, or absolute). */
export function localModelFiles(settings: LocalEmbeddingsConfig) {
    // A relative folder is searched in the working folder and then in the project (like the other data files)
    const folder = path.isAbsolute(settings.PATH) ? settings.PATH : resolveAppFile(settings.PATH);
    return {
        folder,
        model: path.join(folder, settings.MODEL_FILE),
        tokenizer: path.join(folder, "tokenizer.json"),
        tokenizerConfig: path.join(folder, "tokenizer_config.json"),
    };
}

/** The files the local provider needs that are not in the folder (their names). */
export function missingLocalModelFiles(settings: LocalEmbeddingsConfig): string[] {
    const files = localModelFiles(settings);
    return [settings.MODEL_FILE, "tokenizer.json"].filter(name => !fs.existsSync(path.join(files.folder, name)));
}

/** The address of one file of a model of Hugging Face, at [revision] (a commit; "main" only for a model without pins). */
export function huggingFaceFileUrl(model: string, file: string, revision: string = "main"): string {
    return `https://huggingface.co/${model.split("/").map(encodeURIComponent).join("/")}/resolve/${encodeURIComponent(revision)}/${encodeURIComponent(file)}`;
}

/** The SHA-256 (hex) of a file, read as a stream (the model is hundreds of MB). */
export async function sha256OfFile(file: string): Promise<string> {
    const hash = crypto.createHash("sha256");
    await pipeline(fs.createReadStream(file), hash);
    return hash.digest("hex");
}

/** The pins that apply to [settings]: the ones of the recommended model, or none (a model of the owner is not checked). */
export function pinsOf(settings: LocalEmbeddingsConfig): ModelPins | null {
    return settings.MODEL === RECOMMENDED_LOCAL_MODEL.model ? RECOMMENDED_LOCAL_MODEL.pins : null;
}

export interface DownloadOptions {
    /** The fetch to use (the tests pass a fake one: nothing leaves the machine) */
    fetch?: (url: string) => Promise<Response>;
    log?: (line: string) => void;
    /** The revision and the hashes to check (default: the ones of the recommended model; null = none, the files are not verified) */
    pins?: ModelPins | null;
}

/**
 * Downloads the files of the model of [settings] into its folder (the ones already there are kept).
 * It asks for the pinned commit (not "main") and checks the SHA-256 of each file before it keeps it: a file that does\n * not match is deleted and the download fails. Each file is written to "<name>.part" and renamed at the end: a cut\n * download never looks complete.
 * Returns the names it downloaded. ONLY for the command of the owner (it downloads hundreds of MB).
 */
export async function downloadLocalModel(settings: LocalEmbeddingsConfig, options: DownloadOptions = {}): Promise<string[]> {
    const fetchFile = options.fetch ?? ((url: string) => fetch(url));
    const log = options.log ?? ((line: string) => console.log(line));
    const files = localModelFiles(settings);
    const pins = options.pins === undefined ? pinsOf(settings) : options.pins;
    if (pins === null) log("This model has no pinned revision or hashes: its files are downloaded from the latest version and NOT verified");
    fs.mkdirSync(files.folder, { recursive: true });

    const downloaded: string[] = [];
    for (const name of [settings.MODEL_FILE, "tokenizer.json", "tokenizer_config.json"]) {
        const target = path.join(files.folder, name);
        if (fs.existsSync(target)) {
            log(`${name}: already there`);
            continue;
        }
        const response = await fetchFile(huggingFaceFileUrl(settings.MODEL, name, pins?.revision));
        if (!response.ok || response.body === null) {
            throw new Error(`${name} could not be downloaded from Hugging Face (HTTP ${response.status})`);
        }
        const partial = `${target}.part`;
        await pipeline(Readable.fromWeb(response.body as any), fs.createWriteStream(partial));
        const expected = pins?.sha256[name];
        if (pins !== null && expected === undefined) {
            fs.rmSync(partial, { force: true });
            throw new Error(`${name} has no pinned SHA-256: it was not kept (add it to the pins of the model)`);
        }
        if (expected !== undefined && (await sha256OfFile(partial)) !== expected.toLowerCase()) {
            fs.rmSync(partial, { force: true });
            throw new Error(`${name} does not match its pinned SHA-256 (revision ${pins!.revision}): it was deleted. Do not use a file that is not the one that was checked`);
        }
        fs.renameSync(partial, target);
        downloaded.push(name);
        log(`${name}: downloaded${expected !== undefined ? " (SHA-256 verified)" : ""}`);
    }
    return downloaded;
}
