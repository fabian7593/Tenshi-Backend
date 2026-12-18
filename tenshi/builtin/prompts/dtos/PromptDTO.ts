import { AiPrompt } from "@TenshiJS/entity/AiPrompt";
import { AiPromptVersion } from "@TenshiJS/entity/AiPromptVersion";
import { parseJsonColumn } from "@TenshiJS/ai/prompts/PromptContent";
import { RenderedPrompt } from "@TenshiJS/ai/prompts/PromptRegistry";
import { TemplateVariable } from "@TenshiJS/ai/prompts/PromptTemplate";

/*
    What the routes of the prompts answer (snake_case, like the rest of the API). Made with the
    generator of automation/ (AiPromptDTO), then adapted: the bodies are read by PromptValidations.ts;
    the ids, dates, states and hashes are the server's.
*/

/** One version; [names] (GET /prompts/:key, 3.2.3) says who wrote it and who published it. */
export function versionToResponse(version: AiPromptVersion, names: ReadonlyMap<string, string> | null = null) {
    const nameOf = (id: string | null) => id === null ? null : names?.get(String(id)) ?? null;
    return {
        id: version.id,
        version: version.version,
        status: version.status,
        source: version.source,
        template: version.template,
        variables: (parseJsonColumn<TemplateVariable[]>(version.variables) ?? []).map(variable => ({ name: variable.name, raw: variable.raw })),
        model: version.model,
        temperature: version.temperature,
        output_schema: parseJsonColumn(version.output_schema),
        notes: version.notes,
        content_hash: version.content_hash,
        created_by: version.created_by,
        published_by: version.published_by,
        ...(names === null ? {} : { created_by_name: nameOf(version.created_by), published_by_name: nameOf(version.published_by) }),
        published_date: version.published_date,
        created_date: version.created_date,
        updated_date: version.updated_date,
    };
}

/** The number of a version among [versions] (null: none). */
function numberOf(id: number | null, versions: Map<number, AiPromptVersion>): number | null {
    return id === null ? null : versions.get(id)?.version ?? null;
}

/** A prompt with the numbers of its active, previous and experiment versions. */
export function promptToResponse(prompt: AiPrompt, versions: Map<number, AiPromptVersion>) {
    return {
        id: prompt.id,
        key: prompt.key,
        description: prompt.description,
        active_version: numberOf(prompt.active_version_id, versions),
        previous_version: numberOf(prompt.previous_version_id, versions),
        experiment: prompt.experiment_version_id === null ? null : {
            version: numberOf(prompt.experiment_version_id, versions),
            percent: prompt.experiment_percent,
            flag: prompt.experiment_flag,
        },
        created_date: prompt.created_date,
        updated_date: prompt.updated_date,
    };
}

/** A prompt with all its versions (GET /prompts/:key). */
export function promptDetailToResponse(prompt: AiPrompt, versions: AiPromptVersion[], names: ReadonlyMap<string, string> = new Map()) {
    return { ...promptToResponse(prompt, new Map(versions.map(version => [version.id, version]))), versions: versions.map(version => versionToResponse(version, names)) };
}

/** A render without a model (POST /prompts/:key/render). */
export function renderToResponse(rendered: RenderedPrompt) {
    return {
        key: rendered.key,
        version: rendered.version,
        variant: rendered.variant,
        origin: rendered.origin,
        text: rendered.text,
        model: rendered.model,
        temperature: rendered.temperature,
        output_schema: rendered.outputSchema,
    };
}
