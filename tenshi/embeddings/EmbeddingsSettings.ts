import { AppConfig, EMBEDDING_PROVIDERS } from "tenshi/config/ConfigManager";
import { localModelFiles, missingLocalModelFiles, RECOMMENDED_LOCAL_MODEL } from "tenshi/embeddings/LocalModelFiles";
import { LOCAL_MODEL_PACKAGES } from "tenshi/embeddings/LocalOnnxEmbedder";

/*
    The rules of EMBEDDINGS while the module embeddings is on (read by the rules of the modules, so the
    start stops with the message, and a hot reload that breaks them is not applied):

      - PROVIDER must be "local", "ai" or "fake";
      - "local" needs its two packages and the files of its model (never downloaded by itself);
      - "ai" needs the module ai (its layer makes the calls and accounts them).
*/

/** Whether a package can be loaded (an optional dependency may be missing). */
export function isPackageInstalled(name: string): boolean {
    try {
        require.resolve(name);
        return true;
    } catch {
        return false;
    }
}

/** What makes EMBEDDINGS unusable (empty = it can work). [isEnabled] says whether another module is on. */
export function embeddingsProblems(config: AppConfig, isEnabled: (module: string) => boolean,
                                   isInstalled: (name: string) => boolean = isPackageInstalled): string[] {
    const embeddings = config.EMBEDDINGS;
    if (!(EMBEDDING_PROVIDERS as readonly string[]).includes(embeddings.PROVIDER)) {
        return [`EMBEDDINGS.PROVIDER "${String(embeddings.PROVIDER).slice(0, 30)}" is not one of ${EMBEDDING_PROVIDERS.join(", ")}`];
    }
    if (embeddings.PROVIDER === "ai") {
        return isEnabled("ai") ? [] : ['EMBEDDINGS.PROVIDER "ai" makes its calls through the AI layer: set MODULES.ai to true, or EMBEDDINGS.PROVIDER to "local"'];
    }
    if (embeddings.PROVIDER !== "local") return [];

    const problems: string[] = [];
    const missingPackages = LOCAL_MODEL_PACKAGES.filter(name => !isInstalled(name));
    if (missingPackages.length > 0) {
        problems.push(`EMBEDDINGS.PROVIDER "local" needs the packages ${missingPackages.join(" and ")} (not installed by default): run npm install ${missingPackages.join(" ")}`);
    }
    const missingFiles = missingLocalModelFiles(embeddings.LOCAL);
    if (missingFiles.length > 0) {
        problems.push(`EMBEDDINGS.PROVIDER "local" needs the files of the model ${embeddings.LOCAL.MODEL} in ${localModelFiles(embeddings.LOCAL).folder} ` +
            `(missing: ${missingFiles.join(", ")}): run npm run embeddings:download -- --yes (the recommended model is about ` +
            `${RECOMMENDED_LOCAL_MODEL.megabytes} MB, ${RECOMMENDED_LOCAL_MODEL.license}), or set EMBEDDINGS.LOCAL.PATH to a folder that has them`);
    }
    return problems;
}

/**
 * The warnings of the start while the module embeddings is on: the provider "ai" sends every text
 * outside and costs (the comment of EMBEDDINGS in tenshi-config.json says it too).
 */
export function embeddingsWarnings(config: AppConfig): string[] {
    if (config.EMBEDDINGS.PROVIDER !== "ai") return [];
    return [`EMBEDDINGS.PROVIDER is "ai": every text of the RAG and of the semantic matcher is SENT to the AI provider of the profile ` +
        `"${config.EMBEDDINGS.AI_PROFILE}" and SPENDS tokens and AI credits (a change of model re-indexes everything again); ` +
        `"local" keeps the texts on this server for free`];
}
