/** The permissions of the routes of the organizations (declared in OrganizationsModule.ts). */
export const ORGANIZATION_PERMISSIONS = Object.freeze({
    /** Every organization of the platform */
    LIST: "organization.get_all",
    CREATE: "organization.create",
    UPDATE: "organization.update",
    CLOSE: "organization.close",
    /** Platform console: suspend and reactivate any company (the super admin only: it is granted to no role) */
    SUSPEND: "organization.suspend",
    /** Platform console: enter any company as support, with a reason (the super admin only; TENANCY.SUPPORT_ACCESS sets what a visit may do) */
    SUPPORT_ACCESS: "organization.support_access",
    /** Hand the ownership of the active organization to another member (only its owner) */
    TRANSFER: "organization.transfer",
    /** See the members of the active organization */
    MEMBER_READ: "organization.member_read",
    /** Add, change and remove members of the active organization */
    MEMBER_MANAGE: "organization.member_manage",
    /** See, create and revoke the invitations of the active organization */
    INVITE: "organization.invite",
    /**
     * Edit the roles of the active organization (copies of the templates and roles of its own). The owner always has it and can
     * give it to the admin, who then edits only roles below its own level (TENANCY.ORG_CUSTOM_ROLES must be on).
     */
    ROLE_MANAGE: "organization.role_manage",
    /** Agency shape (TENANCY.SUB_ACCOUNTS): see the client workspaces of the active company and their overview */
    CLIENT_READ: "organization.client_read",
    /** Agency shape: create client workspaces, write the rules of the team access and assign people to workspaces */
    CLIENT_MANAGE: "organization.client_manage",
    /** Agency shape: hand a client workspace over to its client (the owner of the agency only) */
    CLIENT_TRANSFER: "organization.client_transfer",
});
