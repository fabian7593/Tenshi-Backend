import { creditOwnerOf } from "tenshi/credits/CreditOwner";
import { getPermissionService } from "tenshi/rbac/PermissionService";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";
import { RagError, ragService } from "tenshi/ai/rag/RagService";
import { spaceKeyOf } from "tenshi/ai/rag/RagSpace";

/*
    Who reads and who changes the sources of a request (3.1.8), shared by the routes of the RAG and the chat (3.1.9):
    the space is the owner of the wallet of credits, changing the sources of a company needs rag.manage, and a client
    workspace of an agency reads the sources the agency shares.
*/

/**
 * 3.1.8: the permission to change the sources of a company (multi-tenant): add, replace, delete and, in an agency, share
 * them with its client workspaces. Every member with rag.get_all reads and searches them; in single mode each person
 * manages their own with rag.create and rag.delete.
 */
export const RAG_MANAGE_PERMISSION = "rag.manage";

/**
 * 3.1.27: the permission to download the files of the sources of a company. Every member who reads the sources reads their
 * text on the screen; taking the file away is for the roles that have it. In single mode each person downloads their own.
 */
export const RAG_DOWNLOAD_PERMISSION = "rag.download";

/** The space of the sources [userId] works with: the person (single mode) or the active organization. */
export function spaceOfUser(userId: string): string {
    return spaceKeyOf(creditOwnerOf(userId));
}

/** Multi-tenant: adding, replacing or deleting a source of the organization needs rag.manage too (RagError FORBIDDEN, 403). */
export async function assertManagesSources(role: string | null | undefined): Promise<void> {
    if (!isMultiTenant()) return;
    if (!(await getPermissionService().check(role, RAG_MANAGE_PERMISSION, currentOrganizationId())).allowed) {
        throw new RagError("FORBIDDEN", `Changing the sources of the company needs the permission ${RAG_MANAGE_PERMISSION}`);
    }
}

/** 3.1.27: whether [role] may download the files of the sources of the request (a source its agency shares, never). */
export async function canDownloadSources(role: string | null | undefined, fromAgency: boolean = false): Promise<boolean> {
    if (!isMultiTenant()) return true;
    return !fromAgency && (await getPermissionService().check(role, RAG_DOWNLOAD_PERMISSION, currentOrganizationId())).allowed;
}

/** The agency whose shared sources the request reads too (a client workspace it still owns), else null. */
export async function sharingAgencyOfRequest(): Promise<string | null> {
    return isMultiTenant() ? ragService().sharingAgencyOf(currentOrganizationId()) : null;
}
