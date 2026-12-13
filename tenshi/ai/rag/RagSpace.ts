import { createHash } from "crypto";
import type { CreditOwner } from "tenshi/credits/CreditOwner";

/*
    3.1.8: whose the sources of the RAG are (the "space"). It is the same owner as the wallet of credits
    (creditOwnerOf), so there is nothing new to set:

      single mode            each person: their own sources, only they see them
      multi mode             the active organization: every member reads them; changing them (add, replace,
                             delete, share) needs the permission rag.manage
      agency (sub-accounts)  the agency and each client workspace, apart; the agency shares some of its
                             sources, read only, with the client workspaces it still owns (not handed over)

    3.1.9: the attachments of a conversation have the space of that conversation ("conv:<id>"): only the chat of that
    conversation reads them, they never count in the limits of the sources, and they go with it.

    A document keeps its space (rag_documents.space). A move of the platform between single and multi-tenant
    mode gives every document the space of the new mode (documentSpaceOf, RagScopeKeys.ts); rag_documents.user_id
    is only who added its current version.
*/

/** The prefix of the space of an organization. */
export const ORGANIZATION_SPACE_PREFIX = "org:";

/** 3.1.9: the prefix of the space of the attachments of one conversation. */
export const CONVERSATION_SPACE_PREFIX = "conv:";

/** The space of the system (documents of nobody, ingested by code). */
export const SYSTEM_SPACE = "*";

/** The key of the space of [owner] (null = the system). */
export function spaceKeyOf(owner: Pick<CreditOwner, "type" | "id"> | null): string {
    if (owner === null) return SYSTEM_SPACE;
    return owner.type === "organization" ? `${ORGANIZATION_SPACE_PREFIX}${owner.id}` : owner.id;
}

/** Whether [space] is the space of an organization. */
export function isOrganizationSpace(space: string): boolean {
    return space.startsWith(ORGANIZATION_SPACE_PREFIX);
}

/** 3.1.9: the space of the attachments of the conversation [conversationId]. */
export function conversationSpaceOf(conversationId: string): string {
    return `${CONVERSATION_SPACE_PREFIX}${conversationId}`;
}

/** Whether [space] is the space of the attachments of a conversation. */
export function isConversationSpace(space: string): boolean {
    return space.startsWith(CONVERSATION_SPACE_PREFIX);
}

/** Who added a document of [space] when the caller does not say it: the person of a personal space, else nobody. */
export function defaultUploaderOf(space: string): string | null {
    return space === SYSTEM_SPACE || isOrganizationSpace(space) || isConversationSpace(space) ? null : space;
}

/**
 * The space a document has in a mode (after a move of the platform): multi-tenant, its organization when it has
 * one; single mode (or a row of no organization), who added it; else the system.
 */
export function documentSpaceOf(document: { tenant_id: string | null; user_id: string | null }, multi: boolean): string {
    if (multi && document.tenant_id) return `${ORGANIZATION_SPACE_PREFIX}${document.tenant_id}`;
    return document.user_id ?? SYSTEM_SPACE;
}

/** The unique key of the document of [source] in a collection of a space of an organization (rag_documents.document_key). */
export function documentKeyOf(tenantId: string | null, space: string, collection: string, source: string): string {
    return createHash("sha256").update(JSON.stringify([tenantId, space, collection, source])).digest("hex");
}
