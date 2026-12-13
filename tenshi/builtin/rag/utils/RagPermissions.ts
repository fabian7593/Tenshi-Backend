/**
 * 3.1.8: the permission to change the sources of a company (multi-tenant): add, replace, delete and, in an agency, share
 * them with its client workspaces. Every member with rag.get_all reads and searches them; in single mode each person
 * manages their own with rag.create and rag.delete.
 */
export const RAG_MANAGE_PERMISSION = "rag.manage";
