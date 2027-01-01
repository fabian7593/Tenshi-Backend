import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { managerInCourse } from "tenshi/persistance/TransactionScope";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { registerLiveUsage } from "tenshi/billing/LiveUsage";
import { hasBetterPlan, limitOf } from "tenshi/billing/Plans";
import { planCodeOf } from "tenshi/features/FeatureFlags";
import { activeEmbedder, isEmbeddingsActive } from "tenshi/embeddings/EmbedderFactory";
import { RagError } from "tenshi/ai/rag/RagService";
import { ORGANIZATION_SPACE_PREFIX } from "tenshi/ai/rag/RagSpace";

/*
    3.1.9, the limits of the sources of a plan (plan_limits, edited by the admin of the plans):

      rag.documents    how many sources a space keeps (the person, the company or the client workspace)
      rag.storage_mb   how much text they keep, in MB (1 MB = 1 048 576 characters)

    Both count what exists now (LiveUsage: GET /me/usage shows them in both modes) and are checked before a source is
    added or replaced (402 with reason rag_limit). A plan without one of them has no such limit, and without the module
    billing there are none. The attachments of a conversation never count: they go with the conversation. The size of one
    file is the plan limit uploads.max_file_mb, and the text of one document AI.LIMITS.MAX_DOCUMENT_CHARS.

    GET /rag/limits shows all of it before an upload, with what indexing a text of a given size costs.
*/

export const RAG_DOCUMENTS_METRIC = "rag.documents";
export const RAG_STORAGE_MB_METRIC = "rag.storage_mb";
export const CHARS_PER_MB = 1024 * 1024;
/** An estimate of the characters of a token in an ordinary text (the charge is the real usage). */
const CHARS_PER_TOKEN = 4;

/** What a refusal of a limit of the sources says (402 rag_limit). */
export interface RagLimitData {
    metric: string;
    limit: number;
    used: number;
    plan: string | null;
    upgrade_available: boolean;
}

/** A source that does not fit in the limits of the plan. */
export class RagLimitError extends RagError {
    constructor(message: string, public readonly limitData: RagLimitData) {
        super("LIMIT_REACHED", message);
    }
}

/** What one ingestion changes in a space: a new source or not, and the characters it adds (negative when it shrinks). */
export interface SourceChange {
    newDocument: boolean;
    chars: number;
}

/** The sources [space] keeps now and their characters (the deleted ones do not count). */
export async function sourcesOf(space: string, manager: EntityManager | null = null): Promise<{ documents: number; chars: number }> {
    const run = manager ?? managerInCourse(await Database.getInstance());
    const [row] = await run.query("SELECT COUNT(*) AS documents, COALESCE(SUM(char_count), 0) AS chars FROM rag_documents WHERE space = ? AND is_deleted = 0", [space]);
    return { documents: Number(row?.documents ?? 0), chars: Number(row?.chars ?? 0) };
}

/** The MB of [chars] with two decimals. */
function megabytesOf(chars: number): number {
    return Math.round((chars / CHARS_PER_MB) * 100) / 100;
}

/** The limit [metric] of the plan of [userId] (null: no limit, or no module billing) and the plan. */
async function limitFor(userId: string, metric: string): Promise<{ plan: string | null; limit: number | null }> {
    if (!isModuleActive("billing")) return { plan: null, limit: null };
    const plan = await planCodeOf({ id: userId });
    return { plan, limit: await limitOf(plan, metric) };
}

/**
 * Refuses [change] in [space] when the plan of [userId] has no room for it (RagLimitError, 402): one more source over
 * rag.documents, or more text over rag.storage_mb. A replacement that does not grow passes.
 */
export async function assertSourceRoom(userId: string, space: string, change: SourceChange): Promise<void> {
    if (!isModuleActive("billing") || (!change.newDocument && change.chars <= 0)) return;
    const used = await sourcesOf(space);
    if (change.newDocument) {
        const { plan, limit } = await limitFor(userId, RAG_DOCUMENTS_METRIC);
        if (limit !== null && used.documents + 1 > limit) {
            throw new RagLimitError(`The plan "${plan ?? ""}" keeps ${limit} sources and there are ${used.documents}: delete one, or move to a plan with more`,
                { metric: RAG_DOCUMENTS_METRIC, limit, used: used.documents, plan, upgrade_available: await hasBetterPlan(plan, RAG_DOCUMENTS_METRIC) });
        }
    }
    if (change.chars > 0) {
        const { plan, limit } = await limitFor(userId, RAG_STORAGE_MB_METRIC);
        if (limit !== null && used.chars + change.chars > limit * CHARS_PER_MB) {
            throw new RagLimitError(`The plan "${plan ?? ""}" keeps ${limit} MB of sources and this text does not fit (${megabytesOf(used.chars)} MB used)`,
                { metric: RAG_STORAGE_MB_METRIC, limit, used: megabytesOf(used.chars), plan, upgrade_available: await hasBetterPlan(plan, RAG_STORAGE_MB_METRIC) });
        }
    }
}

/**
 * About how many credits indexing [chars] characters costs: the tokens the model of the embeddings reads. 0 when the
 * embeddings are off or local (nothing is sent outside), or without the module credits.
 */
export async function indexCreditsOf(chars: number): Promise<number> {
    if (chars <= 0 || !isModuleActive("credits") || !isEmbeddingsActive()) return 0;
    // "ai:<provider>/<model>" is a model of the AI layer, charged like any other call; the local ones cost nothing
    const match = /^ai:([^/]+)\/(.+)$/.exec(activeEmbedder().modelKey);
    if (match === null) return 0;
    // Loaded here: the credits import the AI layer, which imports the RAG
    const { creditService } = require("tenshi/credits/CreditService");
    const { creditsOf } = require("tenshi/credits/CreditMath");
    const rate = await creditService().repository.rateFor(match[1], match[2]);
    return creditsOf(rate, { inputTokens: Math.ceil(chars / CHARS_PER_TOKEN), outputTokens: 0, cachedInputTokens: 0 });
}

/** GET /rag/limits: the sources of [space] against the plan of [userId], the limits of one file, and the cost of indexing [chars]. */
export async function sourceLimitsOf(userId: string, space: string, chars: number | null) {
    const used = await sourcesOf(space);
    const documents = await limitFor(userId, RAG_DOCUMENTS_METRIC);
    const storage = await limitFor(userId, RAG_STORAGE_MB_METRIC);
    let maxFileMb: number | null = null;
    if (isModuleActive("uploads")) {
        // Loaded here: the uploads read the billing, and the config checks import them
        const { maxFileBytesOf } = require("tenshi/uploads/UploadSettings");
        maxFileMb = megabytesOf(await maxFileBytesOf(userId));
    }
    return {
        plan: documents.plan,
        documents: { used: used.documents, limit: documents.limit },
        storage_mb: { used: megabytesOf(used.chars), limit: storage.limit },
        max_file_mb: maxFileMb,
        max_document_chars: ConfigManager.getInstance().getConfig().AI.LIMITS.MAX_DOCUMENT_CHARS,
        index_credits: chars === null ? null : await indexCreditsOf(chars),
    };
}

/** The space of the owner of a plan: the organization (multi-tenant) or the person. */
function spaceOfOwner(ownerId: string): string {
    return isMultiTenant() ? `${ORGANIZATION_SPACE_PREFIX}${ownerId}` : ownerId;
}

// GET /me/usage shows the sources as they are now, in both modes: the same count the limits check
registerLiveUsage(RAG_DOCUMENTS_METRIC, async (ownerId) => (await sourcesOf(spaceOfOwner(ownerId))).documents, { everyMode: true });
registerLiveUsage(RAG_STORAGE_MB_METRIC, async (ownerId) => megabytesOf((await sourcesOf(spaceOfOwner(ownerId))).chars), { everyMode: true });
