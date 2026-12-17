import { config } from "@TenshiJS/index";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { ragService, RagSearchPart } from "@TenshiJS/ai/rag/RagService";
import { sharingAgencyOfRequest, spaceOfUser } from "@TenshiJS/ai/rag/RagAccess";
import { ORGANIZATION_SPACE_PREFIX } from "@TenshiJS/ai/rag/RagSpace";
import { RagHit } from "@TenshiJS/ai/rag/RagTypes";

/*
    The files the AI reads for a person: the ones of the company of the request (or of the person, without companies) and the
    ones its agency shares with this client workspace. Nothing else: another company is never one of the parts.
*/

/** The collection of the files of a space that the chat and the agents read. */
export const CHAT_COLLECTION = "default";

/** Where the files of [userId] are in the company of the request (none without the module rag or without a file). */
export async function companyFileParts(userId: string): Promise<RagSearchPart[]> {
    if (!isModuleActive("rag")) return [];
    const parts: RagSearchPart[] = [];
    const space = spaceOfUser(userId);
    if (await ragService().countInSpace(space) > 0) parts.push({ scope: { space, collection: CHAT_COLLECTION } });
    const agencyId = await sharingAgencyOfRequest();
    if (agencyId !== null) parts.push({ scope: { space: `${ORGANIZATION_SPACE_PREFIX}${agencyId}`, collection: CHAT_COLLECTION }, agencyId });
    return parts;
}

/** The pieces of [parts] about [question], the closest first (AI.RAG.TOP_K, and AI.RAG.MIN_SIMILARITY by meaning). */
export async function searchFiles(parts: RagSearchPart[], question: string, userId: string, purpose: string): Promise<RagHit[]> {
    if (parts.length === 0) return [];
    return (await ragService().searchParts(parts, question, config.AI.RAG.TOP_K, { purpose, userId }, { minSimilarity: config.AI.RAG.MIN_SIMILARITY })).hits;
}
