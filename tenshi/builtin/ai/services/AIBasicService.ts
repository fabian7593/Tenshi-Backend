import { getAIClient } from "@TenshiJS/ai/AI";
import { AIViewer } from "@TenshiJS/ai/memory/ConversationStore";
import { prompts } from "@TenshiJS/ai/prompts/PromptRegistry";
import { PromptError } from "@TenshiJS/ai/prompts/PromptTemplate";
import { usageToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";

/*
    The samples of structured output (POST /ai/structured) and embeddings (POST /ai/embed).
    The instructions and the schema of the extraction are the prompt "ai.task_extractor" of the
    registry (tenshi/ai/prompts/seeds/ai.task_extractor.md; its versions in the database with the module prompts).
*/

/** The prompt of the extraction. */
export const TASK_EXTRACTOR_PROMPT = "ai.task_extractor";

/** A task extracted from a text (the shape of the schema of the prompt ai.task_extractor). */
export interface ExtractedTask {
    title: string;
    priority: "low" | "medium" | "high";
    due_date: string | null;
    tags: string[];
}

export class AIBasicService {

    /** Extracts a task from [text]: JSON validated against the schema of the prompt, retried when invalid. */
    async extractTask(viewer: AIViewer, text: string) {
        const prompt = await prompts.get(TASK_EXTRACTOR_PROMPT).render({}, { userId: viewer.userId, role: viewer.role ?? null });
        if (prompt.outputSchema === null) {
            throw new PromptError("invalid", `The prompt ${TASK_EXTRACTOR_PROMPT} v${prompt.version} has no output_schema`);
        }
        const structured = await getAIClient("fast").structured<ExtractedTask>(
            prompt.toRequest(text),
            prompt.outputSchema,
            prompt.context({ purpose: "structured:task", userId: viewer.userId }),
            { schemaName: "task" },
        );
        return {
            task: structured.value,
            attempts: structured.attempts,
            usage: usageToResponse(structured.usage),
            model: structured.result.model,
            provider: structured.result.provider,
            prompt: { key: prompt.key, version: prompt.version },
        };
    }

    /** One vector per text (the "embeddings" profile). */
    async embed(viewer: AIViewer, texts: string[]) {
        const result = await getAIClient("embeddings").embed(texts, { purpose: "embed", userId: viewer.userId });
        return {
            model: result.model,
            provider: result.provider,
            dimensions: result.vectors[0]?.length ?? 0,
            vectors: result.vectors,
            usage: usageToResponse(result.usage),
        };
    }
}
