import fs from "fs";
import path from "path";
import ConfigManager, { APP_ROOT } from "tenshi/config/ConfigManager";
import { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { CheckedPromptContent, checkedPromptKey, checkPromptContent, MAX_NOTES_CHARS, promptContentHash } from "tenshi/ai/prompts/PromptContent";
import { PromptError } from "tenshi/ai/prompts/PromptTemplate";

/*
    The prompt files of a project: one Markdown file per prompt, a frontmatter and the template.

        ---
        key: support.reply
        description: The answer of the support desk to a customer
        temperature: 0.2
        notes: First version
        output_schema:
          { "type": "object", "properties": { "answer": { "type": "string" } }, "required": ["answer"] }
        ---
        You answer the customers of {{{company}}}. The customer wrote:
        <customer_message>
        {{message}}
        </customer_message>

    Keys of the frontmatter: key (default: the file name without .md), description, model, temperature,
    notes and output_schema (JSON; the lines indented under it are part of it). Everything after the
    second "---" is the template.

    Where they are: the prompts of Tenshi (tenshi/ai/prompts/seeds, the ones of its modules included) and then the folders of
    AI.PROMPTS.SEED_DIRS (default src/prompts, relative to the project): a file of the application with
    the key of one of Tenshi replaces it. With the module prompts they are the seeds of the database
    (PromptSeeder.ts); without it they are the prompts themselves (version 0).
*/

/** The prompts that come with Tenshi (the RAG answer...). */
export const CORE_PROMPTS_DIR = path.resolve(__dirname, "seeds");

/** One prompt file, read and checked. */
export interface PromptSeed extends CheckedPromptContent {
    key: string;
    description: string | null;
    notes: string | null;
    contentHash: string;
    /** The file it came from (for the messages) */
    file: string;
}

const FRONTMATTER_KEYS = ["key", "description", "model", "temperature", "notes", "output_schema"];

/** The frontmatter lines as name → text (indented lines continue the value of the name above them). */
function frontmatterOf(lines: string[], file: string): Record<string, string> {
    const values: Record<string, string> = {};
    let current: string | null = null;
    for (const line of lines) {
        if (line.trim() === "" && current === null) continue;
        const match = /^([A-Za-z_]+)\s*:\s?(.*)$/.exec(line);
        if (match && !/^\s/.test(line)) {
            current = match[1].toLowerCase();
            if (!FRONTMATTER_KEYS.includes(current)) {
                throw new PromptError("invalid", `${file}: "${match[1]}" is not a key of a prompt file (use ${FRONTMATTER_KEYS.join(", ")})`);
            }
            values[current] = match[2];
        } else if (current !== null) {
            values[current] += `\n${line}`;
        } else {
            throw new PromptError("invalid", `${file}: the frontmatter line "${line.trim().slice(0, 40)}" is not "name: value"`);
        }
    }
    return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value.trim()]));
}

/** A prompt file read from its text. [fileName] gives the default key ("support.reply.md" → "support.reply"). */
export function parsePromptFile(text: string, fileName: string): PromptSeed {
    const lines = String(text ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
    let front: Record<string, string> = {};
    let body = lines;
    if (lines[0]?.trim() === "---") {
        const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
        if (end < 0) throw new PromptError("invalid", `${fileName}: the frontmatter starts with "---" but never ends with another "---"`);
        front = frontmatterOf(lines.slice(1, end), fileName);
        body = lines.slice(end + 1);
    }
    const key = checkedPromptKey(front.key || path.basename(fileName).replace(/\.md$/i, ""));

    let outputSchema: JsonSchema | null = null;
    if (front.output_schema) {
        try {
            outputSchema = JSON.parse(front.output_schema);
        } catch {
            throw new PromptError("invalid", `${fileName}: output_schema is not valid JSON`);
        }
    }
    const notes = front.notes ? front.notes.slice(0, MAX_NOTES_CHARS) : null;
    let content: CheckedPromptContent;
    try {
        content = checkPromptContent({ template: body.join("\n").trim(), model: front.model, temperature: front.temperature, outputSchema });
    } catch (error: any) {
        throw new PromptError("invalid", `${fileName}: ${error.message}`, error.details ?? []);
    }
    return { key, description: front.description || null, notes, ...content, contentHash: promptContentHash(content), file: fileName };
}

/** The folders of prompt files: Tenshi's, then the ones of AI.PROMPTS.SEED_DIRS (relative to the project). */
export function promptSeedDirs(seedDirs: string[] = ConfigManager.getInstance().getConfig().AI.PROMPTS.SEED_DIRS): string[] {
    return [CORE_PROMPTS_DIR, ...seedDirs.map(dir => (path.isAbsolute(dir) ? dir : path.resolve(APP_ROOT, dir)))];
}

/**
 * Every prompt file of [dirs] (the .md files of each folder, not of its subfolders, and not its README.md),
 * read and checked.
 * A later folder replaces a key of an earlier one; two files with one key in the same folder are an
 * error. A folder that does not exist has no prompts.
 */
export function loadPromptSeeds(dirs: string[] = promptSeedDirs()): PromptSeed[] {
    const byKey = new Map<string, PromptSeed>();
    for (const dir of dirs) {
        if (!fs.existsSync(dir)) continue;
        const inThisDir = new Set<string>();
        for (const name of fs.readdirSync(dir).filter(file => file.toLowerCase().endsWith(".md") && file.toLowerCase() !== "readme.md").sort()) {
            const seed = parsePromptFile(fs.readFileSync(path.join(dir, name), "utf8"), name);
            if (inThisDir.has(seed.key)) {
                throw new PromptError("invalid", `Two prompt files of ${path.basename(dir)} have the key "${seed.key}" (${name})`);
            }
            inThisDir.add(seed.key);
            byKey.set(seed.key, seed);
        }
    }
    return [...byKey.values()];
}
