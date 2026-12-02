/** The permissions of the routes of the organizations (declared in OrganizationsModule.ts). */
export const ORGANIZATION_PERMISSIONS = Object.freeze({
    /** Every organization of the platform */
    LIST: "organization.get_all",
    CREATE: "organization.create",
    UPDATE: "organization.update",
    CLOSE: "organization.close",
    /** Hand the ownership of the active organization to another member (only its owner) */
    TRANSFER: "organization.transfer",
    /** See the members of the active organization */
    MEMBER_READ: "organization.member_read",
    /** Add, change and remove members of the active organization */
    MEMBER_MANAGE: "organization.member_manage",
    /** See, create and revoke the invitations of the active organization */
    INVITE: "organization.invite",
});
