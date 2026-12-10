/*
    The audit that cannot be turned off.

      Security events   always written, even with AUDIT.ENABLED=false, marked is_security = 1 and
                        kept for AUDIT.SECURITY_RETENTION_DAYS (longer than the rest):
                        logins (right and wrong), logouts and revocations, 2FA on and off, password
                        changes and resets, roles, permissions and their assignments, modules turned
                        on and off, reloads of the configuration, refunds and manual confirmations of
                        payments, and the export and deletion of personal data.
      Declared actions  the auditedActions of each module (defineModule): always written too, with
                        the normal retention.
      Everything else   (entity.created / updated / deleted of the generic CRUD) follows
                        AUDIT.ENABLED.
*/

/** The security events of Tenshi (the names of the events, or of the actions written directly). */
export const SECURITY_AUDIT_ACTIONS: ReadonlyArray<string> = Object.freeze([
    // Sessions
    "user.logged_in", "user.login_failed", "user.logged_out", "session.revoked",
    // Second factor and passwords
    "user.two_factor_enabled", "user.two_factor_disabled", "user.password_changed",
    // The email of the account (the address that receives the reset links)
    "user.email_change_requested", "user.email_changed",
    // Roles, permissions and their assignments
    "role.created", "role.updated", "role.deleted", "role.permissions_changed", "user.role_changed",
    // The configuration and the modules
    "config.changed", "module.enabled", "module.disabled",
    // Money moved by hand
    "payment.refunded", "payment.manual_approved", "payment.manual_rejected", "payment.refund_resolved",
    // Personal data
    "privacy.data_exported", "privacy.account_deleted",
    // Organizations (multi-tenant, A2b): who enters, leaves, owns or invites, and every bypass of the filter
    "organization.created", "organization.updated", "organization.closed", "organization.closing_scheduled", "organization.closing_canceled",
    "organization.member_added", "organization.member_changed", "organization.member_removed",
    "organization.invitation_created", "organization.invitation_accepted", "organization.invitation_revoked", "organization.invitation_resent",
    "organization.role_created", "organization.role_updated", "organization.role_deleted", "organization.role_reset",
    "organization.switched", "organization.ownership_transferred", "tenant.bypassed",
    // The agency shape: workspaces, the rules of the team access, who entered a client, transfers
    "organization.client_created", "organization.client_entered", "organization.agency_rule_changed", "organization.client_assignment_changed", "organization.client_transferred", "organization.agency_access_changed",
    // What does not fit the plan is paused (2.1p): a client workspace paused or resumed (who enters changes)
    "organization.client_paused", "organization.client_resumed",
    // The custom domain of a company (2.1q): where its people sign in and its invitations lead
    "organization.domain_verified", "organization.domain_failed",
    // The platform console: a company suspended or reactivated, and every visit of the super admin to a company
    "organization.suspended", "organization.reactivated", "organization.support_started", "organization.support_ended",
]);

const SECURITY = new Set(SECURITY_AUDIT_ACTIONS);

/** Whether [action] is a security event (always written, kept longer). */
export function isSecurityAction(action: string): boolean {
    return SECURITY.has(action);
}

/** The audited actions the modules declare (read lazily: the registry loads the modules). */
function declaredActions(): string[] {
    try {
        return require("tenshi/modules/ModuleRegistry").moduleRegistry.auditedActions();
    } catch {
        return [];
    }
}

/** Whether [action] is always written (a security event or an action a module declares). */
export function isMandatoryAuditAction(action: string): boolean {
    return isSecurityAction(action) || declaredActions().includes(action);
}
