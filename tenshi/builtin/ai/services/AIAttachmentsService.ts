import { config } from "@TenshiJS/index";
import { DEFAULT_PROFILE } from "@TenshiJS/ai/AIConfig";
import { AIViewer, ConversationStore } from "@TenshiJS/ai/memory/ConversationStore";
import { AiConversation } from "@TenshiJS/ai/entities/AiConversation";
import { RagDocument } from "@TenshiJS/entity/RagDocument";
import { IngestResult, ragService } from "@TenshiJS/ai/rag/RagService";
import { assertManagesSources, spaceOfUser } from "@TenshiJS/ai/rag/RagAccess";
import { assertSourceRoom } from "@TenshiJS/ai/rag/RagLimits";
import { conversationSpaceOf } from "@TenshiJS/ai/rag/RagSpace";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";
import { AttachmentInput } from "@TenshiJS/builtin/ai/dtos/AIRequestDTO";
import { attachmentToResponse, conversationRowToResponse } from "@TenshiJS/builtin/ai/dtos/AIResponseDTO";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { CHAT_COLLECTION } from "@TenshiJS/builtin/ai/utils/CompanyFiles";

/*
    3.1.9, the attachments of a conversation (module rag): a file for one moment. It is a document of the RAG
    in the space of the conversation ("conv:<id>"), indexed like a source (it says "queued", then "indexed"),
    read by every question of that conversation, and deleted for good with it. It never counts in the limits
    of the sources and nobody else sees it. AI.CHAT.MAX_ATTACHMENTS caps how many a conversation keeps.

    When it is worth it for everybody, "save" moves it to the sources of my space: a new source (or a new
    version of the source with its name), indexed again, inside the limits of the plan and, in a company,
    with the permission rag.manage.

    Only the owner of the conversation adds, reads, removes or saves its attachments (another one answers
    404). A new chat with a file first creates its conversation (POST /ai/conversations).
*/

export class AIAttachmentsService {
    private storeInstance: ConversationStore | null = null;

    /** Created on first use (the database is connected by then). */
    private store(): ConversationStore {
        if (this.storeInstance === null) this.storeInstance = new ConversationStore();
        return this.storeInstance;
    }

    /** POST /ai/conversations { title? }: a new empty conversation of mine (a chat that starts with a file). */
    async createConversation(viewer: AIViewer, title: string) {
        return conversationRowToResponse(await this.store().create(viewer.userId, title, DEFAULT_PROFILE));
    }

    /** The attachments live in the RAG: without the module rag there are none (409). */
    private assertRag(): void {
        if (!isModuleActive("rag")) throw AIRequestError.conflict("The attachments of a conversation need the module rag (MODULES.rag)");
    }

    /** A conversation of the viewer (another one answers 404, also for the super admin). */
    private async ownConversation(viewer: AIViewer, id: string): Promise<AiConversation> {
        const conversation = await this.store().findOwned(id, { ...viewer, isAdmin: false });
        if (conversation === null) throw AIRequestError.notFound("Conversation");
        return conversation;
    }

    /** POST /ai/conversations/:id/attachments: adds a file to one of my conversations (queued to be indexed). */
    async add(viewer: AIViewer, conversationId: string, input: AttachmentInput) {
        this.assertRag();
        const conversation = await this.ownConversation(viewer, conversationId);
        const space = conversationSpaceOf(conversation.id);
        const max = config.AI.CHAT.MAX_ATTACHMENTS;
        if (await ragService().countInSpace(space) >= max) {
            throw AIRequestError.conflict(`A conversation keeps at most ${max} attachments (AI.CHAT.MAX_ATTACHMENTS): remove one first`);
        }
        const scope = { space, collection: CHAT_COLLECTION };
        const result: IngestResult = input.extractionId !== null
            ? await ragService().ingestExtraction(scope, viewer.userId, input.extractionId, input.title)
            : await ragService().ingest({ scope, source: input.source!, text: input.text!, title: input.title, uploadedBy: viewer.userId });
        return { conversation_id: conversation.id, ...attachmentToResponse(result.document) };
    }

    /** GET /ai/conversations/:id/attachments: the attachments of one of my conversations, the newest first. */
    async list(viewer: AIViewer, conversationId: string) {
        const conversation = await this.ownConversation(viewer, conversationId);
        if (!isModuleActive("rag")) return [];
        const page = await ragService().list(conversationSpaceOf(conversation.id), { collection: null, status: null }, 1, Math.max(1, config.AI.CHAT.MAX_ATTACHMENTS));
        return page.rows.map(attachmentToResponse);
    }

    /** 3.1.27: one attachment of one of my conversations, to read it or to download it (404 for another person, the super admin too). */
    async one(viewer: AIViewer, conversationId: string, attachmentId: number): Promise<RagDocument> {
        this.assertRag();
        const conversation = await this.ownConversation(viewer, conversationId);
        return ragService().get(conversationSpaceOf(conversation.id), attachmentId);
    }

    /** DELETE /ai/conversations/:id/attachments/:attachmentId: removes it for good ("Remove"). */
    async remove(viewer: AIViewer, conversationId: string, attachmentId: number) {
        this.assertRag();
        const conversation = await this.ownConversation(viewer, conversationId);
        const document = await ragService().purgeDocument(conversationSpaceOf(conversation.id), attachmentId);
        return { id: document.id, deleted: true };
    }

    /**
     * POST /ai/conversations/:id/attachments/:attachmentId/save: moves it to the sources of my space ("Save it in the
     * sources"), inside the limits of the plan (402 rag_limit) and, in a company, with rag.manage (403).
     */
    async save(viewer: AIViewer, conversationId: string, attachmentId: number): Promise<IngestResult> {
        this.assertRag();
        const conversation = await this.ownConversation(viewer, conversationId);
        await assertManagesSources(viewer.role);
        const target = { space: spaceOfUser(viewer.userId), collection: CHAT_COLLECTION };
        return ragService().moveTo(conversationSpaceOf(conversation.id), attachmentId, target, viewer.userId,
            change => assertSourceRoom(viewer.userId, target.space, change));
    }
}
