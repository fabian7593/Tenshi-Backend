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

/** The agency whose shared sources the request reads too (a client workspace it still owns), else null. */
export async function sharingAgencyOfRequest(): Promise<string | null> {
    return isMultiTenant() ? ragService().sharingAgencyOf(currentOrganizationId()) : null;
}
